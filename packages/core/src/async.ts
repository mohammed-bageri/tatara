/**
 * Maps over items with at most `limit` calls in flight, keeping input order in the result.
 * A rejection rejects the whole map; callers that must not stop catch inside `fn`.
 */
export async function mapWithConcurrency<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	if (!Number.isInteger(limit) || limit < 1) throw new Error("limit must be a positive integer");
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await fn(items[index] as T, index);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

/** A wait that ran past its bound; `timeoutMs` is the bound. */
export class TimeoutError extends Error {
	readonly timeoutMs: number;
	constructor(timeoutMs: number, message = `Timed out after ${timeoutMs}ms`) {
		super(message);
		this.name = "TimeoutError";
		this.timeoutMs = timeoutMs;
	}
}

/**
 * Settles with `work`, or rejects with `error()` (default a `TimeoutError`) once `timeoutMs`
 * passes. The timer is cleared either way. The work itself is not cancelled: it may still land.
 */
export async function withTimeout<T>(
	work: Promise<T> | (() => Promise<T>),
	timeoutMs: number,
	error: () => Error = () => new TimeoutError(timeoutMs),
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(error()), timeoutMs);
	});
	try {
		return await Promise.race([typeof work === "function" ? work() : work, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** Resolves after `ms`; rejects with the signal's reason when it aborts first. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/** `baseMs × factor^(attempt − 1)`, capped at `maxMs`, less up to `jitter` of it at random. */
export interface ExponentialBackoff {
	baseMs: number;
	/** default 2 */
	factor?: number;
	/** default no cap */
	maxMs?: number;
	/**
	 * the share of the delay taken off at random, 0–1 (default 0.2): retries of work that failed
	 * together spread out instead of landing together. The curve without jitter is the upper bound.
	 */
	jitter?: number;
}

/** An exponential backoff, or explicit delays (the last repeats; used as given, no jitter). */
export type BackoffPolicy = ExponentialBackoff | readonly number[];

/** The wait before retry number `attempt` (1 is the first retry) under `policy`. */
export function backoff(
	policy: BackoffPolicy,
	attempt: number,
	random: () => number = Math.random,
): number {
	const n = Math.max(1, Math.floor(attempt));
	if (isDelayList(policy))
		return policy.length === 0 ? 0 : (policy[Math.min(n, policy.length) - 1] as number);
	const { baseMs, factor = 2, maxMs = Number.POSITIVE_INFINITY, jitter = 0.2 } = policy;
	const raw = Math.min(maxMs, baseMs * factor ** (n - 1));
	const share = Math.min(1, Math.max(0, jitter));
	return Math.round(raw * (1 - share * random()));
}

const isDelayList = (policy: BackoffPolicy): policy is readonly number[] => Array.isArray(policy);

export interface RetryOptions {
	/** the waits between tries */
	backoff: BackoffPolicy;
	/** tries in all, the first included (default: one per listed delay plus one; 3 for exponential) */
	attempts?: number;
	/** whether an error is worth another try (default: every error is) */
	retryIf?: (error: unknown, attempt: number) => boolean;
	/** stops waiting and rejects with its reason */
	signal?: AbortSignal;
}

/** Calls `fn` until it resolves or the tries run out; rejects with the last error. */
export async function retry<T>(
	fn: (attempt: number) => Promise<T>,
	options: RetryOptions,
): Promise<T> {
	const attempts =
		options.attempts ?? (isDelayList(options.backoff) ? options.backoff.length + 1 : 3);
	for (let attempt = 1; ; attempt++) {
		try {
			return await fn(attempt);
		} catch (error) {
			if (attempt >= attempts || !(options.retryIf?.(error, attempt) ?? true)) throw error;
		}
		await sleep(backoff(options.backoff, attempt), options.signal);
	}
}
