/** @tatara/ai: one AI client over Gemini, OpenAI and Claude with fallback, streaming, tools, JSON and embeddings. */
export {
	type ClaudeClient,
	type ClaudeEffort,
	type ClaudeOptions,
	classifyClaudeError,
	claudeProvider,
} from "./claude.ts";
export {
	type AI,
	type AIConfig,
	type AIEmbeddings,
	type AIJsonResponse,
	type AILogger,
	type AIProviders,
	type AIResponse,
	type AISchema,
	createAI,
	type EmbedOptions,
	type GenerateOptions,
	type JsonOptions,
	type ProviderName,
	RETRY_PROFILES,
	type RetryOption,
	type RetryProfile,
} from "./client.ts";
export {
	AIError,
	type AIErrorCode,
	type AIErrorKind,
	type AIErrorOptions,
	AITimeoutError,
	classifyByMessage,
	classifyByStatus,
	classifyError,
	EmbeddingDimensionError,
	isAIError,
	isBlockedResponse,
	isExhaustionError,
	isTimeoutError,
	isTransientError,
} from "./errors.ts";
export {
	classifyGeminiError,
	type GeminiClient,
	type GeminiOptions,
	geminiProvider,
} from "./gemini.ts";
export { parseAiJson } from "./json.ts";
export {
	classifyOpenAIError,
	type OpenAIClient,
	type OpenAIOptions,
	openaiProvider,
} from "./openai.ts";
export { DEFAULT_PRICING, estimateCostUsd, type ModelPrice, type PricingTable } from "./pricing.ts";
export { type StandardSchemaLike, toJsonSchema } from "./schema.ts";
export { type AIStream, type AIStreamResult, type SSEOptions, sseResponse } from "./stream.ts";
export {
	type AITool,
	type AIToolContext,
	type AIToolEvent,
	type AIToolResult,
	type AIToolStep,
	defineTool,
	type RunToolsOptions,
	type RunToolsResult,
} from "./tools.ts";
export type {
	AIEmbeddingResult,
	AIEmbedRequest,
	AIFileInput,
	AIMessage,
	AIProvider,
	AIProviderResult,
	AIRequest,
	AIResponseFormat,
	AIStreamChunk,
	AIToolCall,
	AIToolChoice,
	AIToolSpec,
	AIUsage,
} from "./types.ts";
export { cosineSimilarity } from "./vector.ts";
