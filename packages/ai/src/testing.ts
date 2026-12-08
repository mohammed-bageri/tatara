/** @tatara/ai/testing: a deterministic fake provider for tests and local development. */
import { type AI, createAI } from "./client.ts";
import type {
	AIProvider,
	AIProviderResult,
	AIRequest,
	AIStreamChunk,
	AIToolCall,
	AIUsage,
} from "./types.ts";

/** What a rule answers: text, an object (sent as JSON), tool calls, or an error to throw. */
export interface FakeReply {
	text?: string;
	json?: unknown;
	toolCalls?: { name: string; arguments?: unknown; id?: string }[];
	usage?: AIUsage;
	finishReason?: string;
	/** Thrown instead of answering, e.g. `new AIError("quota", "QUOTA_EXCEEDED")` */
	error?: unknown;
	/** Waits before answering (honours the request's signal), to test deadlines and aborts */
	delayMs?: number;
}

export type FakeMatcher = string | RegExp | ((request: AIRequest) => boolean);

export interface FakeRule {
	/** A substring or pattern of the prompt (or of the last user/tool message), or a predicate */
	match: FakeMatcher;
	reply: FakeReply | string | ((request: AIRequest) => FakeReply | string);
	/** Answers this many times, then the rule is skipped. Unlimited when unset. */
	times?: number;
}

export interface FakeProviderOptions {
	/** Tried in order; the first match answers */
	rules?: FakeRule[];
	/** When no rule matches. Default: the text "fake reply". */
	fallback?: FakeReply | string | ((request: AIRequest) => FakeReply | string);
	/** Default "fake" */
	model?: string;
	/** Default "fake-embedding" */
	embeddingModel?: string;
	/** Vector length when `embed` gets no `dimensions`. Default 256. */
	embeddingDimensions?: number;
	/** Default { promptTokens: 10, completionTokens: 20, totalTokens: 30 } */
	usage?: AIUsage;
	/** Words per streamed chunk. Default 1. */
	wordsPerChunk?: number;
}

export interface FakeProvider extends AIProvider {
	/** Every request, in order */
	readonly calls: AIRequest[];
	/** Every embedded text, in order */
	readonly embedded: string[];
	reset(): void;
}

const DEFAULT_USAGE: AIUsage = { promptTokens: 10, completionTokens: 20, totalTokens: 30 };

/** What a matcher reads: the latest user or tool turn, else the prompt. */
function latestText(request: AIRequest): string {
	const last = request.messages?.at(-1);
	return last && last.role !== "assistant" ? last.content : request.prompt;
}

function matches(matcher: FakeMatcher, request: AIRequest): boolean {
	if (typeof matcher === "function") return matcher(request);
	const texts = [request.prompt, latestText(request)];
	return texts.some((t) => (typeof matcher === "string" ? t.includes(matcher) : matcher.test(t)));
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}

/** A deterministic unit vector: a hashed bag of lowercased words (Arabic punctuation included). */
export function hashEmbedding(text: string, dimensions = 256): number[] {
	const vector = new Array<number>(dimensions).fill(0);
	const tokens = text
		.toLowerCase()
		.split(/[\s،؛؟,;:.!?()[\]{}'"]+/)
		.filter(Boolean);
	for (const token of tokens) {
		let hash = 0;
		for (let i = 0; i < token.length; i++) hash = (hash * 31 + token.charCodeAt(i)) | 0;
		const add = (index: number, weight: number) => {
			vector[index] = (vector[index] ?? 0) + weight;
		};
		add(Math.abs(hash % dimensions), 1);
		add(Math.abs((hash >> 8) % dimensions), 0.5);
		add(Math.abs((hash >> 16) % dimensions), 0.25);
	}
	const norm = Math.hypot(...vector);
	return norm > 0 ? vector.map((v) => v / norm) : vector;
}

/**
 * A provider that answers from rules, streams word by word, calls tools and embeds by hashing.
 * No network; always configured. Inspect `calls` to assert what was sent.
 */
export function fakeProvider(options: FakeProviderOptions = {}): FakeProvider {
	const model = options.model ?? "fake";
	const dimensions = options.embeddingDimensions ?? 256;
	const rules = (options.rules ?? []).map((rule) => ({ ...rule, used: 0 }));
	const calls: AIRequest[] = [];
	const embedded: string[] = [];

	async function answer(request: AIRequest): Promise<AIProviderResult> {
		calls.push(request);
		const rule = rules.find(
			(r) => (r.times === undefined || r.used < r.times) && matches(r.match, request),
		);
		if (rule) rule.used++;
		const source = rule ? rule.reply : (options.fallback ?? "fake reply");
		const got = typeof source === "function" ? source(request) : source;
		const reply: FakeReply = typeof got === "string" ? { text: got } : got;
		if (reply.delayMs) await sleep(reply.delayMs, request.signal);
		if (request.signal?.aborted) throw request.signal.reason;
		if (reply.error !== undefined) throw reply.error;
		const toolCalls: AIToolCall[] = (reply.toolCalls ?? []).map((c, i) => ({
			id: c.id ?? `fake-call-${calls.length}-${i}`,
			name: c.name,
			arguments: c.arguments ?? {},
		}));
		const text = reply.text ?? (reply.json === undefined ? "" : JSON.stringify(reply.json));
		return {
			text,
			model: request.model ?? model,
			usage: reply.usage ?? options.usage ?? DEFAULT_USAGE,
			finishReason: reply.finishReason ?? (toolCalls.length ? "tool_calls" : "stop"),
			...(toolCalls.length ? { toolCalls } : {}),
			raw: reply,
		};
	}

	const provider: FakeProvider = {
		configured: true,
		label: "fake",
		embeddingModel: options.embeddingModel ?? "fake-embedding",
		embeddingDimensions: dimensions,
		calls,
		embedded,
		generate: answer,
		async *stream(request): AsyncIterable<AIStreamChunk> {
			const { text, ...rest } = await answer(request);
			const words = text.match(/\S+\s*|\s+/g) ?? [];
			const size = options.wordsPerChunk ?? 1;
			for (let i = 0; i < words.length; i += size) {
				if (request.signal?.aborted) throw request.signal.reason;
				yield { type: "text", text: words.slice(i, i + size).join("") };
				// a real stream yields between chunks; lets an abort land mid-stream
				await new Promise((resolve) => setImmediate(resolve));
			}
			yield { type: "finish", ...rest };
		},
		async embed(texts, request) {
			if (request.signal?.aborted) throw request.signal.reason;
			embedded.push(...texts);
			const size = request.dimensions ?? dimensions;
			const tokens = texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
			return {
				embeddings: texts.map((t) => hashEmbedding(t, size)),
				usage: { promptTokens: tokens, completionTokens: 0, totalTokens: tokens },
			};
		},
		reset() {
			calls.length = 0;
			embedded.length = 0;
			for (const rule of rules) rule.used = 0;
		},
	};
	return provider;
}

/** `createAI` over one fake provider named "fake": no retries, a silent logger, free models. */
export function createFakeAI(options: FakeProviderOptions = {}): {
	ai: AI<"fake">;
	provider: FakeProvider;
} {
	const provider = fakeProvider(options);
	const free = { inputPerMillion: 0, outputPerMillion: 0 };
	const ai = createAI({
		providers: { fake: provider },
		default: "fake",
		logger: { warn() {} },
		retryDelaysMs: "none",
		pricing: {
			[options.model ?? "fake"]: free,
			[provider.embeddingModel ?? "fake-embedding"]: free,
		},
	});
	return { ai, provider };
}
