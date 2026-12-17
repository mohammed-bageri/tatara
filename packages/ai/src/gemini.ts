import type {
	Content,
	EmbedContentParameters,
	FunctionCallingConfigMode,
	GenerateContentParameters,
	Part,
} from "@google/genai";
import { AIError, checkedVectors, classifyByMessage } from "./errors.ts";
import { geminiSchema } from "./schema.ts";
import type {
	AIProvider,
	AIProviderResult,
	AIRequest,
	AIStreamChunk,
	AIToolCall,
	AIUsage,
} from "./types.ts";

interface GeminiUsage {
	promptTokenCount?: number | undefined;
	candidatesTokenCount?: number | undefined;
	thoughtsTokenCount?: number | undefined;
	totalTokenCount?: number | undefined;
}

interface GeminiResponse {
	text?: string | undefined;
	usageMetadata?: GeminiUsage | undefined;
	promptFeedback?: { blockReason?: string | undefined } | undefined;
	candidates?:
		| {
				finishReason?: string | undefined;
				content?: { role?: string | undefined; parts?: Part[] | undefined } | undefined;
		  }[]
		| undefined;
}

/** The part of `GoogleGenAI` the provider calls; pass one as `client` to reuse or fake it. */
export interface GeminiClient {
	models: {
		generateContent(params: GenerateContentParameters): Promise<GeminiResponse>;
		/** `stream` falls back to one `generateContent` reply without it */
		generateContentStream?(
			params: GenerateContentParameters,
		): Promise<AsyncIterable<GeminiResponse>>;
		embedContent(params: EmbedContentParameters): Promise<{
			embeddings?: { values?: number[] | undefined }[] | undefined;
		}>;
	};
}

export interface GeminiOptions {
	/** Unset or empty: the provider counts as not configured */
	apiKey?: string | undefined;
	/** Default "gemini-2.5-flash"; handles text and files */
	model?: string;
	/** Default "gemini-embedding-001". Changing it invalidates every stored vector. */
	embeddingModel?: string;
	/** Output dimensions for `embed`; the model's native size when unset */
	embeddingDimensions?: number;
	/**
	 * Tokens a thinking model may spend before answering; a request's `thinkingBudget` wins.
	 * 0 turns thinking off on 2.5 Flash, -1 lets the model decide. Unset: the model's default.
	 */
	thinkingBudget?: number;
	/**
	 * Gemini API version. Default: `GOOGLE_GENAI_API_VERSION`, else "v1beta"; v1 lacks the
	 * `-latest` aliases, preview models and context caching.
	 */
	apiVersion?: string;
	client?: GeminiClient;
}

const GEMINI_EMBED_BATCH = 100;

const SAFETY_FINISH = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII"]);

// Gemini often sends calls without ids; ours are kept out of the functionResponse we send back
const LOCAL_ID = "gemini-call-";

const MODES: Record<NonNullable<AIRequest["toolChoice"]>, string> = {
	auto: "AUTO",
	required: "ANY",
	none: "NONE",
};

export function classifyGeminiError(error: unknown): AIError {
	return classifyByMessage(error, "Gemini");
}

function promptParts(request: AIRequest): Part[] {
	const text = { text: request.prompt };
	if (!request.file) return [text];
	return [
		{
			inlineData: {
				mimeType: request.file.mimeType,
				data: Buffer.from(request.file.data).toString("base64"),
			},
		},
		text,
	];
}

/** The tool's output as the object Gemini's functionResponse needs. */
function functionResponse(content: string): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(content);
		if (typeof value === "object" && value !== null && !Array.isArray(value)) {
			return value as Record<string, unknown>;
		}
		return { result: value };
	} catch {
		return { result: content };
	}
}

// providerData can come back from a client: replay only what the model itself produced
function replayableParts(data: unknown): Part[] | undefined {
	const parts = (data as Content | undefined)?.parts;
	if (!Array.isArray(parts)) return undefined;
	return parts.flatMap((p): Part[] => {
		const kept: Part = {
			...(typeof p.text === "string" ? { text: p.text } : {}),
			...(p.functionCall ? { functionCall: p.functionCall } : {}),
			...(typeof p.thought === "boolean" ? { thought: p.thought } : {}),
			...(typeof p.thoughtSignature === "string" ? { thoughtSignature: p.thoughtSignature } : {}),
		};
		return Object.keys(kept).length ? [kept] : [];
	});
}

function contents(request: AIRequest): GenerateContentParameters["contents"] {
	if (!request.messages?.length) return request.file ? promptParts(request) : request.prompt;
	const turns: Content[] = [{ role: "user", parts: promptParts(request) }];
	for (const m of request.messages) {
		if (m.role === "user") turns.push({ role: "user", parts: [{ text: m.content }] });
		else if (m.role === "assistant") {
			const parts = replayableParts(m.providerData) ?? [
				...(m.content ? [{ text: m.content }] : []),
				...(m.toolCalls ?? []).map((c) => ({
					functionCall: {
						...(c.id.startsWith(LOCAL_ID) ? {} : { id: c.id }),
						name: c.name,
						args: (c.arguments ?? {}) as Record<string, unknown>,
					},
				})),
			];
			turns.push({ role: "model", parts });
		} else {
			const part: Part = {
				functionResponse: {
					...(m.toolCallId.startsWith(LOCAL_ID) ? {} : { id: m.toolCallId }),
					name: m.name,
					response: functionResponse(m.content),
				},
			};
			// the answers to one turn's calls go back together in one user turn
			const last = turns.at(-1);
			if (last?.role === "user" && last.parts?.every((p) => p.functionResponse)) {
				last.parts.push(part);
			} else turns.push({ role: "user", parts: [part] });
		}
	}
	return turns;
}

function usageOf(u: GeminiUsage | undefined): AIUsage | undefined {
	if (!u) return undefined;
	const promptTokens = u.promptTokenCount ?? 0;
	const thoughtTokens = u.thoughtsTokenCount;
	// thoughts are billed as output, so they count as completion tokens
	const completionTokens = (u.candidatesTokenCount ?? 0) + (thoughtTokens ?? 0);
	return {
		promptTokens,
		completionTokens,
		totalTokens: u.totalTokenCount ?? promptTokens + completionTokens,
		...(thoughtTokens === undefined ? {} : { thoughtTokens }),
	};
}

function checkFinish(
	blockReason: string | undefined,
	finishReason: string | undefined,
	usage: AIUsage | undefined,
): void {
	const blocked = blockReason ?? (SAFETY_FINISH.has(finishReason ?? "") ? finishReason : undefined);
	if (blocked) {
		throw new AIError(
			`AI generation was blocked by safety filters (${blocked}). Please revise your input.`,
			"SAFETY_FILTER",
		);
	}
	if (finishReason === "MAX_TOKENS") {
		throw new AIError(
			"AI generation was truncated at the token limit. Increase maxTokens or shorten the prompt.",
			"MAX_TOKENS",
			{ usage },
		);
	}
}

function toolCallsOf(parts: Part[]): AIToolCall[] {
	return parts.flatMap((p, i) =>
		p.functionCall?.name
			? [
					{
						id: p.functionCall.id ?? `${LOCAL_ID}${i}`,
						name: p.functionCall.name,
						arguments: p.functionCall.args ?? {},
					},
				]
			: [],
	);
}

/** Answer text without thoughts; `response.text` warns when there are function calls. */
function textOf(parts: Part[]): string {
	return parts
		.filter((p) => typeof p.text === "string" && !p.thought)
		.map((p) => p.text)
		.join("");
}

export function geminiProvider(options: GeminiOptions): AIProvider {
	const model = options.model ?? "gemini-2.5-flash";
	const embeddingModel = options.embeddingModel ?? "gemini-embedding-001";
	let client: Promise<GeminiClient> | undefined = options.client
		? Promise.resolve(options.client)
		: undefined;
	const getClient = () => {
		client ??= import("@google/genai").then(
			({ GoogleGenAI }) =>
				new GoogleGenAI({
					apiKey: options.apiKey ?? "",
					// GOOGLE_GENAI_API_VERSION is left to the SDK, which also maps "beta"
					...(options.apiVersion || !process.env.GOOGLE_GENAI_API_VERSION
						? { apiVersion: options.apiVersion || "v1beta" }
						: {}),
				}),
		);
		return client;
	};

	function params(request: AIRequest): GenerateContentParameters {
		const config: NonNullable<GenerateContentParameters["config"]> = {};
		if (request.jsonMode || request.responseFormat) config.responseMimeType = "application/json";
		if (request.responseFormat) {
			config.responseJsonSchema = geminiSchema(request.responseFormat.schema);
		}
		if (request.system !== undefined) config.systemInstruction = request.system;
		if (request.temperature !== undefined) config.temperature = request.temperature;
		if (request.maxTokens !== undefined) config.maxOutputTokens = request.maxTokens;
		const thinkingBudget = request.thinkingBudget ?? options.thinkingBudget;
		if (thinkingBudget !== undefined) config.thinkingConfig = { thinkingBudget };
		if (request.tools?.length) {
			config.tools = [
				{
					functionDeclarations: request.tools.map((t) => ({
						name: t.name,
						...(t.description === undefined ? {} : { description: t.description }),
						parametersJsonSchema: geminiSchema(t.parameters),
					})),
				},
			];
			if (request.toolChoice) {
				config.toolConfig = {
					functionCallingConfig: { mode: MODES[request.toolChoice] as FunctionCallingConfigMode },
				};
			}
		}
		if (request.signal) config.abortSignal = request.signal;
		if (request.timeout !== undefined) config.httpOptions = { timeout: request.timeout };
		return {
			model: request.model ?? model,
			contents: contents(request),
			...(Object.keys(config).length ? { config } : {}),
		};
	}

	async function generate(request: AIRequest): Promise<AIProviderResult> {
		const p = params(request);
		const response = await (await getClient()).models.generateContent(p);
		const candidate = response.candidates?.[0];
		const finishReason = candidate?.finishReason;
		const usage = usageOf(response.usageMetadata);
		checkFinish(response.promptFeedback?.blockReason, finishReason, usage);
		const parts = candidate?.content?.parts ?? [];
		const toolCalls = toolCallsOf(parts);
		return {
			text: toolCalls.length ? textOf(parts) : (response.text ?? ""),
			model: p.model,
			usage,
			finishReason,
			...(toolCalls.length ? { toolCalls, providerData: candidate?.content } : {}),
			raw: response,
		};
	}

	async function* stream(request: AIRequest): AsyncIterable<AIStreamChunk> {
		const sdk = await getClient();
		if (!sdk.models.generateContentStream) {
			const { text, ...rest } = await generate(request);
			if (text) yield { type: "text", text };
			yield { type: "finish", ...rest };
			return;
		}
		const p = params(request);
		const chunks = await sdk.models.generateContentStream(p);
		let usage: AIUsage | undefined;
		let finishReason: string | undefined;
		let blockReason: string | undefined;
		const parts: Part[] = [];
		for await (const chunk of chunks) {
			usage = usageOf(chunk.usageMetadata) ?? usage;
			blockReason ??= chunk.promptFeedback?.blockReason;
			const candidate = chunk.candidates?.[0];
			finishReason = candidate?.finishReason ?? finishReason;
			const got = candidate?.content?.parts;
			const text = got ? textOf(got) : (chunk.text ?? "");
			if (got) parts.push(...got);
			if (text) yield { type: "text", text };
		}
		checkFinish(blockReason, finishReason, usage);
		const toolCalls = toolCallsOf(parts);
		yield {
			type: "finish",
			model: p.model,
			usage,
			finishReason,
			...(toolCalls.length ? { toolCalls, providerData: { role: "model", parts } } : {}),
			raw: undefined,
		};
	}

	return {
		configured: Boolean(options.apiKey) || options.client !== undefined,
		label: "Gemini",
		embeddingModel,
		...(options.embeddingDimensions === undefined
			? {}
			: { embeddingDimensions: options.embeddingDimensions }),
		classifyError: classifyGeminiError,
		generate,
		stream,
		async embed(texts, { dimensions, timeout, signal }) {
			const size = dimensions ?? options.embeddingDimensions;
			const config: NonNullable<EmbedContentParameters["config"]> = {};
			if (size !== undefined) config.outputDimensionality = size;
			if (signal) config.abortSignal = signal;
			if (timeout !== undefined) config.httpOptions = { timeout };
			const embeddings: number[][] = [];
			// the Gemini API takes at most 100 texts per request
			for (let i = 0; i < texts.length; i += GEMINI_EMBED_BATCH) {
				const batch = texts.slice(i, i + GEMINI_EMBED_BATCH);
				const res = await (await getClient()).models.embedContent({
					model: embeddingModel,
					contents: batch,
					...(Object.keys(config).length ? { config } : {}),
				});
				embeddings.push(
					...checkedVectors(
						res.embeddings?.map((e) => e.values),
						batch.length,
					),
				);
			}
			// the Gemini Developer API reports no token usage for embeddings
			return { embeddings };
		},
	};
}
