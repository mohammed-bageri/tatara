import type { EmbedContentParameters, GenerateContentParameters } from "@google/genai";
import { AIError, checkedVectors, classifyByMessage } from "./errors.ts";
import type { AIProvider, AIRequest } from "./types.ts";

/** The part of `GoogleGenAI` the provider calls; pass one as `client` to reuse or fake it. */
export interface GeminiClient {
	models: {
		generateContent(params: GenerateContentParameters): Promise<{
			text?: string | undefined;
			usageMetadata?:
				| {
						promptTokenCount?: number | undefined;
						candidatesTokenCount?: number | undefined;
						thoughtsTokenCount?: number | undefined;
						totalTokenCount?: number | undefined;
				  }
				| undefined;
			promptFeedback?: { blockReason?: string | undefined } | undefined;
			candidates?: { finishReason?: string | undefined }[] | undefined;
		}>;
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
	client?: GeminiClient;
}

const GEMINI_EMBED_BATCH = 100;

const SAFETY_FINISH = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII"]);

export function classifyGeminiError(error: unknown): AIError {
	return classifyByMessage(error, "Gemini");
}

function contents(request: AIRequest): GenerateContentParameters["contents"] {
	if (!request.file) return request.prompt;
	return [
		{
			inlineData: {
				mimeType: request.file.mimeType,
				data: Buffer.from(request.file.data).toString("base64"),
			},
		},
		{ text: request.prompt },
	];
}

export function geminiProvider(options: GeminiOptions): AIProvider {
	const model = options.model ?? "gemini-2.5-flash";
	const embeddingModel = options.embeddingModel ?? "gemini-embedding-001";
	let client: Promise<GeminiClient> | undefined = options.client
		? Promise.resolve(options.client)
		: undefined;
	const getClient = () => {
		client ??= import("@google/genai").then(
			({ GoogleGenAI }) => new GoogleGenAI({ apiKey: options.apiKey ?? "" }),
		);
		return client;
	};

	return {
		configured: Boolean(options.apiKey) || options.client !== undefined,
		label: "Gemini",
		embeddingModel,
		classifyError: classifyGeminiError,
		async generate(request) {
			const used = request.model ?? model;
			const config: NonNullable<GenerateContentParameters["config"]> = {};
			if (request.jsonMode) config.responseMimeType = "application/json";
			if (request.system !== undefined) config.systemInstruction = request.system;
			if (request.temperature !== undefined) config.temperature = request.temperature;
			if (request.maxTokens !== undefined) config.maxOutputTokens = request.maxTokens;
			const thinkingBudget = request.thinkingBudget ?? options.thinkingBudget;
			if (thinkingBudget !== undefined) config.thinkingConfig = { thinkingBudget };
			if (request.signal) config.abortSignal = request.signal;
			if (request.timeout !== undefined) config.httpOptions = { timeout: request.timeout };
			const response = await (await getClient()).models.generateContent({
				model: used,
				contents: contents(request),
				...(Object.keys(config).length ? { config } : {}),
			});
			const finishReason = response.candidates?.[0]?.finishReason;
			const blocked =
				response.promptFeedback?.blockReason ??
				(SAFETY_FINISH.has(finishReason ?? "") ? finishReason : undefined);
			if (blocked) {
				throw new AIError(
					`AI generation was blocked by safety filters (${blocked}). Please revise your input.`,
					"SAFETY_FILTER",
				);
			}
			const u = response.usageMetadata;
			const promptTokens = u?.promptTokenCount ?? 0;
			const thoughtTokens = u?.thoughtsTokenCount;
			// thoughts are billed as output, so they count as completion tokens
			const completionTokens = (u?.candidatesTokenCount ?? 0) + (thoughtTokens ?? 0);
			const usage = u
				? {
						promptTokens,
						completionTokens,
						totalTokens: u.totalTokenCount ?? promptTokens + completionTokens,
						...(thoughtTokens === undefined ? {} : { thoughtTokens }),
					}
				: undefined;
			if (finishReason === "MAX_TOKENS") {
				throw new AIError(
					"AI generation was truncated at the token limit. Increase maxTokens or shorten the prompt.",
					"MAX_TOKENS",
					{ usage },
				);
			}
			return {
				text: response.text ?? "",
				model: used,
				usage,
				finishReason,
				raw: response,
			};
		},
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
