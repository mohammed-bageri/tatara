import type OpenAI from "openai";
import { AIError, checkedVectors, classifyByStatus } from "./errors.ts";
import {
	FILTERED,
	filePart,
	type OpenAIResponse,
	parseArguments,
	type ResponseParams,
	type ResponseStreamParams,
	responseParams,
	responseResult,
	responseUsage,
	TRUNCATED,
} from "./openai-responses.ts";
import type {
	AIProvider,
	AIProviderResult,
	AIRequest,
	AIStreamChunk,
	AIToolCall,
	AIUsage,
} from "./types.ts";

type ChatParams = OpenAI.Chat.ChatCompletionCreateParamsNonStreaming;
type ChatStreamParams = OpenAI.Chat.ChatCompletionCreateParamsStreaming;
type ChatMessage = OpenAI.Chat.ChatCompletionMessageParam;
type EmbeddingParams = OpenAI.Embeddings.EmbeddingCreateParams;
interface RequestOptions {
	signal?: AbortSignal;
	timeout?: number;
}

/** The SDK's per-request options, as a spreadable argument list (empty when there are none). */
function requestOptions(r: {
	signal?: AbortSignal | undefined;
	timeout?: number | undefined;
}): [] | [RequestOptions] {
	if (!r.signal && r.timeout === undefined) return [];
	return [
		{
			...(r.signal ? { signal: r.signal } : {}),
			...(r.timeout === undefined ? {} : { timeout: r.timeout }),
		},
	];
}

interface ChatUsage {
	prompt_tokens: number;
	completion_tokens: number;
	total_tokens: number;
}

interface ChatCompletion {
	choices: {
		message?: {
			content?: string | null;
			tool_calls?: { id: string; function?: { name: string; arguments: string } }[] | null;
		};
		finish_reason?: string | null;
	}[];
	usage?: ChatUsage | undefined;
}

interface ChatChunk {
	choices: {
		delta?: {
			content?: string | null;
			tool_calls?:
				| { index: number; id?: string; function?: { name?: string; arguments?: string } }[]
				| undefined;
		};
		finish_reason?: string | null;
	}[];
	usage?: ChatUsage | null | undefined;
}

/** The part of the `OpenAI` client the provider calls; pass one as `client` to reuse or fake it. */
export interface OpenAIClient {
	chat: {
		completions: {
			/** Streams (an async iterable of chunks) when `params.stream` is true */
			create(
				params: ChatParams | ChatStreamParams,
				options?: RequestOptions,
			): Promise<ChatCompletion | AsyncIterable<ChatChunk>>;
		};
	};
	responses: {
		/** Streams (an async iterable of events) when `params.stream` is true */
		create(
			params: ResponseParams | ResponseStreamParams,
			options?: RequestOptions,
		): Promise<OpenAIResponse | AsyncIterable<unknown>>;
	};
	embeddings: {
		create(
			params: EmbeddingParams,
			options?: RequestOptions,
		): Promise<{
			data: { embedding: number[] }[];
			usage?: { prompt_tokens: number; total_tokens: number };
		}>;
	};
}

export interface OpenAIOptions {
	/** Unset or empty: the provider counts as not configured */
	apiKey?: string | undefined;
	baseURL?: string;
	/**
	 * Default "chat" (Chat Completions, which compatible servers offer too). "responses" is OpenAI's
	 * own API: gpt-6 models take tools only there. Files always go through it.
	 */
	api?: "chat" | "responses";
	/** How hard a reasoning model thinks, with `api: "responses"`; the model's default when unset */
	effort?: Exclude<OpenAI.ReasoningEffort, null>;
	/** Default "gpt-4o-mini", for text prompts */
	model?: string;
	/** Default "gpt-4o", for prompts with a file; with `api: "responses"`, `model` */
	fileModel?: string;
	/** Default "text-embedding-3-small". Changing it invalidates every stored vector. */
	embeddingModel?: string;
	/** Output dimensions for `embed`; the model's native size when unset */
	embeddingDimensions?: number;
	client?: OpenAIClient;
}

export function classifyOpenAIError(error: unknown): AIError {
	return classifyByStatus(error, "OpenAI");
}

function chatUsage(u: ChatUsage | null | undefined): AIUsage | undefined {
	return u
		? {
				promptTokens: u.prompt_tokens,
				completionTokens: u.completion_tokens,
				totalTokens: u.total_tokens,
			}
		: undefined;
}

function chatMessages(request: AIRequest): ChatMessage[] {
	const messages: ChatMessage[] = [
		...(request.system === undefined ? [] : [{ role: "system" as const, content: request.system }]),
		{ role: "user", content: request.prompt },
	];
	for (const m of request.messages ?? []) {
		if (m.role === "user") messages.push({ role: "user", content: m.content });
		else if (m.role === "tool") {
			messages.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
		} else {
			messages.push({
				role: "assistant",
				content: m.content || null,
				...(m.toolCalls?.length
					? {
							tool_calls: m.toolCalls.map((c) => ({
								id: c.id,
								type: "function" as const,
								function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) },
							})),
						}
					: {}),
			});
		}
	}
	return messages;
}

function chatParams(request: AIRequest, used: string): ChatParams {
	const params: ChatParams = { model: used, messages: chatMessages(request) };
	if (request.temperature !== undefined) params.temperature = request.temperature;
	if (request.maxTokens !== undefined) params.max_completion_tokens = request.maxTokens;
	if (request.responseFormat) {
		const { name, schema, strict } = request.responseFormat;
		params.response_format = { type: "json_schema", json_schema: { name, schema, strict } };
	} else if (request.jsonMode) params.response_format = { type: "json_object" };
	if (request.tools?.length) {
		params.tools = request.tools.map((t) => ({
			type: "function",
			function: {
				name: t.name,
				...(t.description === undefined ? {} : { description: t.description }),
				parameters: t.parameters,
			},
		}));
		if (request.toolChoice) params.tool_choice = request.toolChoice;
	}
	return params;
}

/** Throws on a filtered or truncated reply; a truncated one is billed, so it carries the usage. */
function checkFinish(finishReason: string | undefined, usage: AIUsage | undefined): void {
	if (finishReason === "content_filter") throw new AIError(FILTERED, "SAFETY_FILTER");
	if (finishReason === "length") throw new AIError(TRUNCATED, "MAX_TOKENS", { usage });
}

function chatResult(completion: ChatCompletion, used: string): AIProviderResult {
	const choice = completion.choices[0];
	const finishReason = choice?.finish_reason ?? undefined;
	const usage = chatUsage(completion.usage);
	checkFinish(finishReason, usage);
	const toolCalls: AIToolCall[] = (choice?.message?.tool_calls ?? []).flatMap((c) =>
		c.function
			? [{ id: c.id, name: c.function.name, arguments: parseArguments(c.function.arguments) }]
			: [],
	);
	return {
		text: choice?.message?.content ?? "",
		model: used,
		usage,
		...(finishReason === undefined ? {} : { finishReason }),
		...(toolCalls.length ? { toolCalls } : {}),
		raw: completion,
	};
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	return typeof (value as AsyncIterable<unknown> | null)?.[Symbol.asyncIterator] === "function";
}

export function openaiProvider(options: OpenAIOptions): AIProvider {
	const model = options.model ?? "gpt-4o-mini";
	const fileModel = options.fileModel ?? "gpt-4o";
	const embeddingModel = options.embeddingModel ?? "text-embedding-3-small";
	let client: Promise<OpenAIClient> | undefined = options.client
		? Promise.resolve(options.client)
		: undefined;
	const getClient = () => {
		client ??= import("openai").then(
			({ default: OpenAISdk }) =>
				new OpenAISdk({
					apiKey: options.apiKey,
					...(options.baseURL ? { baseURL: options.baseURL } : {}),
					maxRetries: 0,
				}),
		);
		return client;
	};

	async function generateWithFile(
		request: AIRequest,
		file: NonNullable<AIRequest["file"]>,
	): Promise<AIProviderResult> {
		if (request.tools?.length || request.messages?.length) {
			throw new AIError("OpenAI takes no tools or messages with a file", "AI_ERROR");
		}
		// Responses API: native PDF and image understanding
		const used = request.model ?? fileModel;
		const params: ResponseParams = {
			model: used,
			input: [
				{
					role: "user",
					content: [filePart(file), { type: "input_text", text: request.prompt }],
				},
			],
		};
		if (request.system !== undefined) params.instructions = request.system;
		if (request.temperature !== undefined) params.temperature = request.temperature;
		if (request.maxTokens !== undefined) params.max_output_tokens = request.maxTokens;
		if (request.responseFormat) {
			const { name, schema, strict } = request.responseFormat;
			params.text = { format: { type: "json_schema", name, schema, strict } };
		} else if (request.jsonMode) params.text = { format: { type: "json_object" } };
		const response = (await (
			await getClient()
		).responses.create(params, ...requestOptions(request))) as OpenAIResponse;
		const usage = responseUsage(response.usage);
		const incomplete = response.incomplete_details?.reason;
		if (incomplete === "max_output_tokens") throw new AIError(TRUNCATED, "MAX_TOKENS", { usage });
		return {
			text: response.output_text ?? "",
			model: used,
			usage,
			...(response.status ? { finishReason: incomplete ?? response.status } : {}),
			raw: response,
		};
	}

	const responsesModel = (request: AIRequest) =>
		request.model ?? (request.file ? options.fileModel : undefined) ?? model;

	async function generateWithResponses(request: AIRequest): Promise<AIProviderResult> {
		const used = responsesModel(request);
		const response = await (await getClient()).responses.create(
			responseParams(request, used, options.effort),
			...requestOptions(request),
		);
		return responseResult(response as OpenAIResponse, used);
	}

	async function* streamWithResponses(request: AIRequest): AsyncIterable<AIStreamChunk> {
		const used = responsesModel(request);
		const events = await (await getClient()).responses.create(
			{ ...responseParams(request, used, options.effort), stream: true },
			...requestOptions(request),
		);
		for await (const event of events as AsyncIterable<OpenAI.Responses.ResponseStreamEvent>) {
			if (event.type === "response.output_text.delta") yield { type: "text", text: event.delta };
			else if (
				event.type === "response.completed" ||
				event.type === "response.incomplete" ||
				event.type === "response.failed"
			) {
				const { text: _, ...rest } = responseResult(event.response as OpenAIResponse, used);
				yield { type: "finish", ...rest };
				return;
			} else if (event.type === "error") {
				throw new AIError(`AI generation failed: ${event.message}`, "AI_ERROR");
			}
		}
		throw new AIError("OpenAI's reply ended before it was complete", "INVALID_RESPONSE");
	}

	async function generate(request: AIRequest): Promise<AIProviderResult> {
		if (options.api === "responses") return generateWithResponses(request);
		if (request.file) return generateWithFile(request, request.file);
		const used = request.model ?? model;
		const completion = await (await getClient()).chat.completions.create(
			chatParams(request, used),
			...requestOptions(request),
		);
		return chatResult(completion as ChatCompletion, used);
	}

	async function* stream(request: AIRequest): AsyncIterable<AIStreamChunk> {
		if (options.api === "responses") {
			yield* streamWithResponses(request);
			return;
		}
		if (request.file) {
			// the Responses API path does not stream: one chunk with the whole reply
			const { text, ...rest } = await generate(request);
			if (text) yield { type: "text", text };
			yield { type: "finish", ...rest };
			return;
		}
		const used = request.model ?? model;
		const res = await (await getClient()).chat.completions.create(
			{ ...chatParams(request, used), stream: true, stream_options: { include_usage: true } },
			...requestOptions(request),
		);
		if (!isAsyncIterable(res)) {
			const { text, ...rest } = chatResult(res, used);
			if (text) yield { type: "text", text };
			yield { type: "finish", ...rest };
			return;
		}
		let usage: AIUsage | undefined;
		let finishReason: string | undefined;
		const calls = new Map<number, { id: string; name: string; args: string }>();
		for await (const chunk of res as AsyncIterable<ChatChunk>) {
			usage = chatUsage(chunk.usage) ?? usage;
			const choice = chunk.choices[0];
			if (!choice) continue;
			const text = choice.delta?.content;
			if (text) yield { type: "text", text };
			for (const part of choice.delta?.tool_calls ?? []) {
				const call = calls.get(part.index) ?? { id: "", name: "", args: "" };
				if (part.id) call.id = part.id;
				if (part.function?.name) call.name += part.function.name;
				if (part.function?.arguments) call.args += part.function.arguments;
				calls.set(part.index, call);
			}
			if (choice.finish_reason) finishReason = choice.finish_reason;
		}
		checkFinish(finishReason, usage);
		const toolCalls = [...calls.values()].map((c) => ({
			id: c.id,
			name: c.name,
			arguments: parseArguments(c.args),
		}));
		yield {
			type: "finish",
			model: used,
			usage,
			...(finishReason === undefined ? {} : { finishReason }),
			...(toolCalls.length ? { toolCalls } : {}),
			raw: undefined,
		};
	}

	return {
		configured: Boolean(options.apiKey) || options.client !== undefined,
		label: "OpenAI",
		embeddingModel,
		...(options.embeddingDimensions === undefined
			? {}
			: { embeddingDimensions: options.embeddingDimensions }),
		classifyError: classifyOpenAIError,
		generate,
		stream,
		async embed(texts, { dimensions, timeout, signal }) {
			const size = dimensions ?? options.embeddingDimensions;
			const res = await (await getClient()).embeddings.create(
				{
					model: embeddingModel,
					input: texts,
					...(size === undefined ? {} : { dimensions: size }),
				},
				...requestOptions({ timeout, signal }),
			);
			const u = res.usage;
			return {
				embeddings: checkedVectors(
					res.data.map((d) => d.embedding),
					texts.length,
				),
				usage: u
					? { promptTokens: u.prompt_tokens, completionTokens: 0, totalTokens: u.total_tokens }
					: undefined,
			};
		},
	};
}
