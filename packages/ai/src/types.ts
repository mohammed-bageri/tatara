import type { AIError } from "./errors.ts";

/** A PDF or image sent as raw bytes, read by the model natively (Arabic/RTL and scans included). */
export interface AIFileInput {
	data: Uint8Array;
	mimeType: string;
}

export interface AIUsage {
	promptTokens: number;
	/** Includes `thoughtTokens`: thinking is billed as output */
	completionTokens: number;
	totalTokens: number;
	/** Thinking tokens, when the provider reports them */
	thoughtTokens?: number;
}

/** A tool call the model asked for. `arguments` is the parsed JSON the model sent. */
export interface AIToolCall {
	id: string;
	name: string;
	arguments: unknown;
}

/**
 * The turns after `prompt` in a multi-turn call (the tool loop builds these). `providerData`
 * is the provider's own record of an assistant turn, replayed as is (Gemini thought signatures).
 */
export type AIMessage =
	| { role: "user"; content: string }
	| { role: "assistant"; content: string; toolCalls?: AIToolCall[]; providerData?: unknown }
	| { role: "tool"; toolCallId: string; name: string; content: string };

/** A tool as a provider sees it: a name and a JSON Schema for its arguments. */
export interface AIToolSpec {
	name: string;
	description?: string;
	parameters: Record<string, unknown>;
}

/** "required": the model must call a tool; "none": it must not. Default "auto". */
export type AIToolChoice = "auto" | "none" | "required";

/** A JSON Schema the reply must follow (OpenAI `json_schema`, Gemini `responseJsonSchema`). */
export interface AIResponseFormat {
	name: string;
	schema: Record<string, unknown>;
	/** OpenAI strict mode; only set when the schema meets its rules (every key required, closed objects) */
	strict: boolean;
}

/** What the client hands a provider for one call. */
export interface AIRequest {
	prompt: string;
	system?: string;
	jsonMode?: boolean;
	/** Used over `jsonMode` by providers that support it; others fall back to JSON mode */
	responseFormat?: AIResponseFormat;
	messages?: AIMessage[];
	tools?: AIToolSpec[];
	toolChoice?: AIToolChoice;
	file?: AIFileInput;
	/** The provider's default (or file) model when unset */
	model?: string;
	temperature?: number;
	maxTokens?: number;
	/** Gemini thinking budget in tokens (0 turns thinking off on 2.5 Flash); others ignore it */
	thinkingBudget?: number;
	/** Per-attempt request timeout in milliseconds */
	timeout?: number;
	signal?: AbortSignal;
}

export interface AIProviderResult {
	text: string;
	/** The model that answered */
	model: string;
	usage?: AIUsage;
	finishReason?: string;
	/** Tools the model asked to call; empty or unset when it answered in text */
	toolCalls?: AIToolCall[];
	/** The assistant turn in the provider's own shape, for `AIMessage.providerData` */
	providerData?: unknown;
	raw: unknown;
}

/** One piece of a streamed reply: text as it arrives, then one `finish`. */
export type AIStreamChunk =
	| { type: "text"; text: string }
	| ({ type: "finish" } & Omit<AIProviderResult, "text">);

export interface AIEmbeddingResult {
	/** One vector per input text, in order */
	embeddings: number[][];
	usage?: AIUsage;
}

export interface AIEmbedRequest {
	dimensions?: number;
	/** Per-attempt request timeout in milliseconds */
	timeout?: number;
	signal?: AbortSignal;
}

/**
 * One AI backend. `geminiProvider` and `openaiProvider` implement it; pass your own (or a fake
 * in tests) under any name in `createAI({ providers })`.
 */
export interface AIProvider {
	/** false when there is no API key: skipped as a fallback, refused as the primary */
	readonly configured: boolean;
	/** Used in error messages */
	readonly label?: string;
	generate(request: AIRequest): Promise<AIProviderResult>;
	/** Streams the reply; the client falls back to one `generate` chunk when unset */
	stream?(request: AIRequest): AsyncIterable<AIStreamChunk>;
	readonly embeddingModel?: string;
	/** The vector length `embed` returns without `dimensions`; checked by the client when set */
	readonly embeddingDimensions?: number;
	embed?(texts: string[], options: AIEmbedRequest): Promise<AIEmbeddingResult>;
	/** Maps an SDK error to an AIError; `classifyError` when unset */
	classifyError?(error: unknown): AIError;
}
