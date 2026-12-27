import { retry } from "@tatara/core";
import { type ClaudeOptions, claudeProvider } from "./claude.ts";
import {
	AIError,
	AITimeoutError,
	classifyError,
	EmbeddingDimensionError,
	isExhaustionError,
	isTransientError,
} from "./errors.ts";
import { type GeminiOptions, geminiProvider } from "./gemini.ts";
import { parseAiJson } from "./json.ts";
import { type OpenAIOptions, openaiProvider } from "./openai.ts";
import { DEFAULT_PRICING, estimateCostUsd, type PricingTable } from "./pricing.ts";
import { type AISchema, isStrictCompatible, toJsonSchema, validate } from "./schema.ts";
import type { AIStream, AIStreamResult } from "./stream.ts";
import {
	type AITool,
	type RunToolsOptions,
	type RunToolsResult,
	runToolLoop,
	toolSpec,
} from "./tools.ts";
import type {
	AIFileInput,
	AIMessage,
	AIProvider,
	AIProviderResult,
	AIRequest,
	AIResponseFormat,
	AIStreamChunk,
	AIToolCall,
	AIToolChoice,
	AIUsage,
} from "./types.ts";

export type { AISchema } from "./schema.ts";

/** pino's `logger.warn(obj, msg)` fits. */
export interface AILogger {
	warn(obj: object, msg: string): void;
}

type ProviderOptions = GeminiOptions | OpenAIOptions | ClaudeOptions;

/** Built-in providers take their options; any name can take a ready `AIProvider`. */
export interface AIProviders {
	gemini?: GeminiOptions | AIProvider;
	openai?: OpenAIOptions | AIProvider;
	claude?: ClaudeOptions | AIProvider;
	[name: string]: ProviderOptions | AIProvider | undefined;
}

/**
 * `interactive`: one quick retry, for a user waiting on the answer. `batch`: 1s/2s/4s, the
 * default. `none`: no retry.
 */
export type RetryProfile = "interactive" | "batch" | "none";

/** A profile, or the waits in milliseconds before each retry of a network error or 5xx. */
export type RetryOption = RetryProfile | readonly number[];

export const RETRY_PROFILES: Readonly<Record<RetryProfile, readonly number[]>> = Object.freeze({
	interactive: Object.freeze([500]),
	batch: Object.freeze([1000, 2000, 4000]),
	none: Object.freeze([]),
});

const delaysOf = (retry: RetryOption): readonly number[] =>
	typeof retry === "string" ? RETRY_PROFILES[retry] : retry;

export interface AIConfig<P extends AIProviders> {
	providers: P;
	default: ProviderName<P>;
	/** Tried when the provider in use fails with an exhaustion error; skipped without an API key */
	fallback?: ProviderName<P> | undefined;
	/** How long a provider that hit an exhaustion error is tried last. Default 60s; 0 disables. */
	cooldownMs?: number;
	/** Retries of a network error or 5xx on the same provider. Default "batch" (1s, 2s, 4s). */
	retryDelaysMs?: RetryOption;
	logger: AILogger;
	/** Merged over DEFAULT_PRICING */
	pricing?: PricingTable;
}

export type ProviderName<P extends AIProviders> = Extract<keyof P, string>;

export interface GenerateOptions<N extends string = string> {
	/** The first provider to try; the configured default when unset */
	provider?: N;
	system?: string;
	jsonMode?: boolean;
	/** A JSON Schema the reply must follow; `generateJson` sets it from a zod schema */
	responseFormat?: AIResponseFormat;
	file?: AIFileInput;
	/** Applies to the first provider only; a fallback uses its own default model */
	model?: string;
	temperature?: number;
	/** Thinking tokens count against it on Gemini 2.5; set `thinkingBudget` for short outputs */
	maxTokens?: number;
	/** Gemini thinking budget in tokens, over the provider's `thinkingBudget`; others ignore it */
	thinkingBudget?: number;
	/** Turns after the prompt: earlier answers, tool calls and their results */
	messages?: AIMessage[];
	/** Tools the model may ask for; their calls come back in `toolCalls`, unexecuted (see `runTools`) */
	tools?: readonly AITool[];
	toolChoice?: AIToolChoice;
	/** Per-attempt request timeout in milliseconds */
	timeout?: number;
	/** Over the client's `retryDelaysMs` for this call */
	retry?: RetryOption;
	/**
	 * Gives up after this long, retries and fallback included, with an AITimeoutError. The call
	 * is not cancelled: the error's `late` settles with the reply, to record its usage and cost.
	 */
	deadlineMs?: number;
	/** Cancels the call, including retries and the fallback */
	signal?: AbortSignal;
}

export interface AIResponse<N extends string = string> {
	text: string;
	/** Who answered; differs from the one asked when the fallback did */
	provider: N;
	model: string;
	usage?: AIUsage;
	/** From the pricing table; null when the model has no price or no usage was reported */
	costUsd: number | null;
	/** The provider's stop reason as reported, e.g. "STOP" (Gemini) or "stop" (OpenAI) */
	finishReason?: string;
	/** Tools the model asked to call, when `tools` were given */
	toolCalls?: AIToolCall[];
	/** The provider's record of this turn; pass it back in `AIMessage.providerData` */
	providerData?: unknown;
	raw: unknown;
}

export interface AIJsonResponse<T, N extends string = string> extends AIResponse<N> {
	data: T;
}

export interface JsonOptions<N extends string = string>
	extends Omit<GenerateOptions<N>, "jsonMode" | "responseFormat"> {
	/**
	 * Send the schema's JSON Schema (OpenAI `json_schema`, Gemini `responseJsonSchema`). Default
	 * true; JSON mode is used anyway when the schema has no JSON Schema or the provider can't.
	 */
	structured?: boolean;
	/** The schema's name for OpenAI. Default "response". */
	schemaName?: string;
}

export interface EmbedOptions<N extends string = string> {
	provider?: N;
	/** Also checked: a vector of another length is an EmbeddingDimensionError */
	dimensions?: number;
	/** Per-attempt request timeout in milliseconds */
	timeout?: number;
	retry?: RetryOption;
	/** Cancels the call, including retries */
	signal?: AbortSignal;
}

export interface AIEmbeddings<N extends string = string> {
	embeddings: number[][];
	provider: N;
	model: string | undefined;
	usage?: AIUsage;
	costUsd: number | null;
}

export interface AI<N extends string = string> {
	generateText(prompt: string, options?: GenerateOptions<N>): Promise<AIResponse<N>>;
	/**
	 * JSON mode on (with the schema's JSON Schema when it has one); parses (tolerating fences and
	 * prose) and validates with `schema` when given
	 */
	generateJson<T = unknown>(
		prompt: string,
		schema?: AISchema<T>,
		options?: JsonOptions<N>,
	): Promise<AIJsonResponse<T, N>>;
	/**
	 * Text deltas as they arrive; `result` has the whole reply, usage and cost. Retries and the
	 * fallback apply until the first delta. Cancel with `signal` or `abort()`.
	 */
	stream(prompt: string, options?: Omit<GenerateOptions<N>, "deadlineMs">): AIStream<N>;
	/** Calls the model, runs the tools it asks for and feeds the results back, up to `maxSteps` */
	runTools(prompt: string, options: RunToolsOptions<N>): Promise<RunToolsResult<N>>;
	/** No fallback: vectors from different models are not comparable */
	embed(texts: string[], options?: EmbedOptions<N>): Promise<AIEmbeddings<N>>;
	resetCooldowns(): void;
}

function isProvider(value: unknown): value is AIProvider {
	return typeof (value as AIProvider | undefined)?.generate === "function";
}

function build(name: string, value: ProviderOptions | AIProvider): AIProvider {
	if (isProvider(value)) return value;
	if (name === "gemini") return geminiProvider(value as GeminiOptions);
	if (name === "openai") return openaiProvider(value as OpenAIOptions);
	if (name === "claude") return claudeProvider(value as ClaudeOptions);
	throw new Error(
		`@tatara/ai: provider "${name}" must be an AIProvider (only gemini, openai and claude take options)`,
	);
}

/** One `generate` reply as a stream, for providers without `stream`. */
async function* generateAsStream(
	provider: AIProvider,
	request: AIRequest,
): AsyncIterable<AIStreamChunk> {
	const { text, ...rest } = await provider.generate(request);
	if (text) yield { type: "text", text };
	yield { type: "finish", ...rest };
}

export function createAI<const P extends AIProviders>(config: AIConfig<P>): AI<ProviderName<P>> {
	type N = ProviderName<P>;
	const providers = new Map<string, AIProvider>();
	for (const [name, value] of Object.entries(config.providers)) {
		if (value !== undefined) providers.set(name, build(name, value));
	}
	for (const name of [config.default, config.fallback]) {
		if (name !== undefined && !providers.has(name)) {
			throw new Error(`@tatara/ai: provider "${name}" is not in providers`);
		}
	}
	const cooldownMs = config.cooldownMs ?? 60_000;
	const defaultDelays = delaysOf(config.retryDelaysMs ?? "batch");
	const pricing: PricingTable = { ...DEFAULT_PRICING, ...config.pricing };
	// per instance, in memory: each process learns on its own, at worst one wasted probe per window
	const cooldownUntil = new Map<string, number>();

	const inCooldown = (name: string) => {
		const until = cooldownUntil.get(name);
		if (until === undefined) return false;
		if (Date.now() >= until) {
			cooldownUntil.delete(name);
			return false;
		}
		return true;
	};

	const usable = (name: string): AIProvider => {
		const provider = providers.get(name);
		if (!provider) {
			throw new AIError(`AI provider "${name}" is not configured`, "INVALID_API_KEY", {
				provider: name,
			});
		}
		if (!provider.configured) {
			throw new AIError(`No API key configured for AI provider "${name}"`, "INVALID_API_KEY", {
				provider: name,
			});
		}
		return provider;
	};

	const cost = (model: string | undefined, usage: AIUsage | undefined) =>
		usage ? estimateCostUsd(pricing, model, usage.promptTokens, usage.completionTokens) : null;

	const classify = (name: string, provider: AIProvider, error: unknown): AIError => {
		const classified =
			error instanceof AIError
				? error
				: (provider.classifyError?.(error) ?? classifyError(error, provider.label ?? name));
		classified.provider ??= name;
		return classified;
	};

	async function attempt<T>(
		name: string,
		provider: AIProvider,
		fn: () => Promise<T>,
		signal: AbortSignal | undefined,
		retryDelays: readonly number[],
	): Promise<T> {
		let error: unknown;
		try {
			return await retry(fn, {
				backoff: retryDelays,
				// the caller gave up: no retry, no fallback, their abort reason as is
				retryIf: (e) => !signal?.aborted && isTransientError(e),
				...(signal ? { signal } : {}),
			});
		} catch (e) {
			if (signal?.aborted) throw signal.reason;
			error = e;
		}
		throw classify(name, provider, error);
	}

	/** Runs `call` down the provider chain: the first, then the fallback on exhaustion. */
	async function withFallback<T>(
		options: GenerateOptions<N>,
		call: (name: string, provider: AIProvider, request: AIRequest) => Promise<T>,
		prompt: string,
	): Promise<T> {
		const first: string = options.provider ?? config.default;
		usable(first);
		const chain = [first];
		const fallback = config.fallback;
		if (fallback !== undefined && fallback !== first && providers.get(fallback)?.configured) {
			chain.push(fallback);
		}
		// a cooling provider goes last, kept as a last resort
		const ordered = [...chain.filter((p) => !inCooldown(p)), ...chain.filter((p) => inCooldown(p))];

		const { provider: _, model, tools, retry: _retry, deadlineMs: _deadline, ...rest } = options;
		const specs = tools?.length ? tools.map(toolSpec) : undefined;
		for (let i = 0; i < ordered.length; i++) {
			const name = ordered[i] as string;
			const provider = providers.get(name) as AIProvider;
			const request: AIRequest = { ...rest, prompt, ...(specs ? { tools: specs } : {}) };
			if (model !== undefined && name === first) request.model = model;
			try {
				return await call(name, provider, request);
			} catch (error) {
				const next = ordered[i + 1];
				if (!isExhaustionError(error)) throw error;
				if (cooldownMs > 0) cooldownUntil.set(name, Date.now() + cooldownMs);
				if (next === undefined) throw error;
				config.logger.warn(
					{ failed: name, next, code: error.code },
					"AI provider unavailable; trying next provider",
				);
			}
		}
		throw new Error("unreachable");
	}

	function response(name: string, result: Omit<AIProviderResult, "text">, text: string) {
		return {
			text,
			provider: name as N,
			model: result.model,
			...(result.finishReason === undefined ? {} : { finishReason: result.finishReason }),
			...(result.usage ? { usage: result.usage } : {}),
			...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}),
			...(result.providerData === undefined ? {} : { providerData: result.providerData }),
			costUsd: cost(result.model, result.usage),
			raw: result.raw,
		} satisfies AIResponse<N>;
	}

	function generateOnce(prompt: string, options: GenerateOptions<N>): Promise<AIResponse<N>> {
		const delays = options.retry === undefined ? defaultDelays : delaysOf(options.retry);
		return withFallback(
			options,
			async (name, provider, request) => {
				const result = await attempt(
					name,
					provider,
					() => provider.generate(request),
					options.signal,
					delays,
				);
				return response(name, result, result.text);
			},
			prompt,
		);
	}

	async function generateText(
		prompt: string,
		options: GenerateOptions<N> = {},
	): Promise<AIResponse<N>> {
		const work = generateOnce(prompt, options);
		const deadlineMs = options.deadlineMs;
		if (deadlineMs === undefined) return work;
		let timer: NodeJS.Timeout | undefined;
		const deadline = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() =>
					reject(
						new AITimeoutError(deadlineMs, work, (options.provider ?? config.default) as string),
					),
				deadlineMs,
			);
		});
		try {
			return await Promise.race([work, deadline]);
		} finally {
			clearTimeout(timer);
		}
	}

	async function generateJson<T>(
		prompt: string,
		schema?: AISchema<T>,
		options: JsonOptions<N> = {},
	): Promise<AIJsonResponse<T, N>> {
		const { structured = true, schemaName = "response", ...rest } = options;
		const json = structured && schema ? toJsonSchema(schema) : undefined;
		const response = await generateText(prompt, {
			...rest,
			jsonMode: true,
			...(json
				? {
						responseFormat: {
							name: schemaName,
							schema: json,
							strict: isStrictCompatible(json),
						},
					}
				: {}),
		});
		let data: T;
		try {
			const parsed = parseAiJson<unknown>(response.text);
			data = schema ? await validate(schema, parsed) : (parsed as T);
		} catch (cause) {
			throw new AIError("AI response was not the expected JSON", "INVALID_RESPONSE", {
				provider: response.provider,
				usage: response.usage,
				costUsd: response.costUsd,
				cause,
			});
		}
		return { ...response, data };
	}

	function stream(
		prompt: string,
		options: Omit<GenerateOptions<N>, "deadlineMs"> = {},
	): AIStream<N> {
		const controller = new AbortController();
		const signal = options.signal
			? AbortSignal.any([options.signal, controller.signal])
			: controller.signal;
		const delays = options.retry === undefined ? defaultDelays : delaysOf(options.retry);
		let settle!: { resolve(r: AIStreamResult<N>): void; reject(e: unknown): void };
		const result = new Promise<AIStreamResult<N>>((resolve, reject) => {
			settle = { resolve, reject };
		});
		result.catch(() => {});

		async function* run(): AsyncGenerator<string, void, undefined> {
			let finished = false;
			try {
				const { name, provider, iterator, first } = await withFallback(
					{ ...options, signal },
					(name, provider, request) =>
						attempt(
							name,
							provider,
							async () => {
								const iterator = (provider.stream?.(request) ??
									generateAsStream(provider, request))[Symbol.asyncIterator]();
								return { name, provider, iterator, first: await iterator.next() };
							},
							signal,
							delays,
						),
					prompt,
				);
				let text = "";
				let next = first;
				try {
					while (!next.done) {
						const chunk = next.value;
						if (chunk.type === "text") {
							text += chunk.text;
							yield chunk.text;
						} else {
							settle.resolve(response(name, chunk, text));
							finished = true;
						}
						if (signal.aborted) throw signal.reason;
						next = await iterator.next();
					}
				} catch (error) {
					if (signal.aborted) throw signal.reason;
					throw classify(name, provider, error);
				} finally {
					await iterator.return?.();
				}
				if (!finished) {
					throw classify(
						name,
						provider,
						new AIError("AI stream ended without finishing", "INVALID_RESPONSE"),
					);
				}
			} catch (error) {
				settle.reject(error);
				throw error;
			} finally {
				// the consumer stopped early: cancel the provider's request
				if (!finished) {
					controller.abort(new Error("AI stream closed before it finished"));
					settle.reject(signal.reason);
				}
			}
		}

		let started = false;
		const generator = run();
		const start = () => {
			if (started) throw new Error("@tatara/ai: a stream can be read once");
			started = true;
			return generator;
		};
		return {
			[Symbol.asyncIterator]: start,
			get result() {
				// read without iterating: drain it so `result` still settles
				if (!started) {
					void (async () => {
						for await (const _ of start()) {
							// draining
						}
					})().catch(() => {});
				}
				return result;
			},
			abort(reason?: unknown) {
				controller.abort(reason ?? new Error("AI stream aborted"));
			},
		};
	}

	async function runTools(prompt: string, options: RunToolsOptions<N>): Promise<RunToolsResult<N>> {
		return runToolLoop((messages, opts) => generateText(prompt, { ...opts, messages }), options);
	}

	async function embed(texts: string[], options: EmbedOptions<N> = {}): Promise<AIEmbeddings<N>> {
		const name: string = options.provider ?? config.default;
		const provider = usable(name);
		const model = provider.embeddingModel;
		const result = { provider: name as N, model };
		if (texts.length === 0) return { ...result, embeddings: [], costUsd: null };
		const embedFn = provider.embed?.bind(provider);
		if (!embedFn) {
			throw new AIError(`AI provider "${name}" does not support embeddings`, "AI_ERROR", {
				provider: name,
			});
		}
		const { provider: _, retry, ...request } = options;
		const delays = retry === undefined ? defaultDelays : delaysOf(retry);
		const { embeddings, usage } = await attempt(
			name,
			provider,
			() => embedFn(texts, request),
			options.signal,
			delays,
		);
		const costUsd =
			usage && model
				? estimateCostUsd(pricing, model, usage.promptTokens, usage.completionTokens)
				: null;
		const expected = options.dimensions ?? provider.embeddingDimensions;
		const wrong =
			expected === undefined ? undefined : embeddings.find((v) => v.length !== expected);
		if (expected !== undefined && wrong) {
			throw new EmbeddingDimensionError(expected, wrong.length, { provider: name, usage, costUsd });
		}
		return { ...result, embeddings, ...(usage ? { usage } : {}), costUsd };
	}

	return {
		generateText,
		generateJson,
		stream,
		runTools,
		embed,
		resetCooldowns: () => cooldownUntil.clear(),
	};
}
