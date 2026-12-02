import { randomUUID } from "node:crypto";
import type { CacheStore } from "./store.ts";

export type LockResult<T> = { acquired: true; value: T } | { acquired: false };

export interface Cache {
	get<T>(key: string): Promise<T | null>;
	set<T>(key: string, value: T, options?: { ttlMs?: number }): Promise<void>;
	/** sets only when absent, e.g. a single-use ticket; true when this call set it */
	add<T>(key: string, value: T, options?: { ttlMs?: number }): Promise<boolean>;
	/** reads and deletes: a value that may be used once (tickets, OAuth state) */
	take<T>(key: string): Promise<T | null>;
	del(...keys: string[]): Promise<void>;
	/** every key under `prefix`, e.g. `orgKey(orgId)` to drop an org's entries */
	delPrefix(prefix: string): Promise<number>;
	/** a counter; `ttlMs` starts its window when it is created (fixed-window rate limits) */
	increment(key: string, options?: { by?: number; ttlMs?: number }): Promise<number>;
	/** milliseconds until the key expires (a counter's window resets); null when missing or no expiry */
	ttl(key: string): Promise<number | null>;
	/**
	 * the cached value, else `fn()` cached for `ttlMs`; a failing store falls back to `fn()`.
	 * Concurrent calls for a key in this process share one lookup and one `fn()`; each joined call
	 * gets its own copy, as from the cache. A `set`, `take`, `del` or `delPrefix` of the key while
	 * `fn()` runs keeps its result out of the cache, and later calls compute afresh.
	 */
	wrap<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T>;
	/**
	 * runs `fn` only while holding the lock, released after; another holder means not acquired.
	 * With `renew`, the lock is extended every `ttlMs / 2` while `fn` runs, so work longer than
	 * `ttlMs` keeps it; a crashed holder's lock still expires after `ttlMs`. `fn`'s signal aborts
	 * when a renewal finds the lock lost (expired and taken), so the work can stop.
	 */
	lock<T>(
		key: string,
		ttlMs: number,
		fn: (signal: AbortSignal) => Promise<T>,
		options?: { renew?: boolean },
	): Promise<LockResult<T>>;
}

export interface CacheOptions {
	/** namespaces every key, e.g. the app name, so apps can share one Redis */
	prefix?: string;
	/** called when `wrap` falls back because the store failed (log it) */
	onError?: (error: unknown, key: string) => void;
}

function assertKey(key: string): string {
	if (!key) throw new Error("Cache keys must not be empty");
	return key;
}

function assertTtl(ttlMs: number | undefined): number | undefined {
	if (ttlMs !== undefined && !(Number.isInteger(ttlMs) && ttlMs > 0))
		throw new Error(`Cache TTLs are positive whole milliseconds, got ${ttlMs}`);
	return ttlMs;
}

const parse = <T>(raw: string | null): T | null => (raw === null ? null : (JSON.parse(raw) as T));

/** What a cache hit would return: a joined `wrap` caller can't change another caller's value. */
const copy = <T>(value: T): T =>
	value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);

interface Load {
	superseded: boolean;
	value: Promise<unknown>;
}

/** The cache contract over any driver's store. */
export function createCache(store: CacheStore, options: CacheOptions = {}): Cache {
	const ns = options.prefix ? `${options.prefix}:` : "";
	const k = (key: string) => ns + assertKey(key);
	/** wrap loads in flight; a write to the key supersedes one, so it neither stores nor is joined */
	const inflight = new Map<string, Load>();
	const supersede = (full: string) => {
		const load = inflight.get(full);
		if (!load) return;
		load.superseded = true;
		inflight.delete(full);
	};

	const cache: Cache = {
		async get(key) {
			return parse(await store.get(k(key)));
		},
		async set(key, value, opts) {
			supersede(k(key));
			await store.set(k(key), JSON.stringify(value), assertTtl(opts?.ttlMs));
		},
		async add(key, value, opts) {
			return store.add(k(key), JSON.stringify(value), assertTtl(opts?.ttlMs));
		},
		async take(key) {
			supersede(k(key));
			return parse(await store.take(k(key)));
		},
		async del(...keys) {
			for (const key of keys) supersede(k(key));
			if (keys.length > 0) await store.del(keys.map(k));
		},
		async delPrefix(prefix) {
			const full = k(prefix);
			for (const key of [...inflight.keys()]) if (key.startsWith(full)) supersede(key);
			return store.delPrefix(full);
		},
		async increment(key, opts) {
			const by = opts?.by ?? 1;
			if (!Number.isSafeInteger(by))
				throw new Error(`Cache increments are whole numbers, got ${by}`);
			return store.increment(k(key), by, assertTtl(opts?.ttlMs));
		},
		async ttl(key) {
			return store.ttl(k(key));
		},
		async wrap<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
			assertTtl(ttlMs);
			const full = k(key);
			const running = inflight.get(full);
			if (running) return copy(await (running.value as Promise<T>));
			const entry: Load = { superseded: false, value: Promise.resolve() };
			entry.value = load(key, ttlMs, fn, entry).finally(() => {
				if (inflight.get(full) === entry) inflight.delete(full);
			});
			inflight.set(full, entry);
			return entry.value as Promise<T>;
		},
		async lock(key, ttlMs, fn, lockOptions) {
			const lockKey = k(`lock:${key}`);
			const token = randomUUID();
			if (!(await store.add(lockKey, token, assertTtl(ttlMs)))) return { acquired: false };
			const lost = new AbortController();
			const renewal = lockOptions?.renew
				? setInterval(
						() => {
							store.extendIfEquals(lockKey, token, ttlMs).then(
								(held) => {
									if (held || lost.signal.aborted) return;
									// stop renewing someone else's lock, and tell the work it no longer holds it
									clearInterval(renewal);
									lost.abort(new Error(`Lost the lock "${key}"`));
								},
								(error: unknown) => options.onError?.(error, key),
							);
						},
						Math.max(1, Math.floor(ttlMs / 2)),
					)
				: undefined;
			renewal?.unref?.();
			try {
				return { acquired: true, value: await fn(lost.signal) };
			} finally {
				if (renewal) clearInterval(renewal);
				// only our own lock: if it expired and someone else took it, theirs stays
				await store.delIfEquals(lockKey, token);
			}
		},
	};

	async function load<T>(
		key: string,
		ttlMs: number,
		fn: () => Promise<T>,
		entry: Load,
	): Promise<T> {
		let cached: string | null = null;
		try {
			cached = await store.get(k(key));
		} catch (error) {
			options.onError?.(error, key);
			return fn();
		}
		if (cached !== null) return JSON.parse(cached);
		const value = await fn();
		// invalidated while it ran: what it computed may predate the write that invalidated it
		if (entry.superseded) return value;
		try {
			await store.set(k(key), JSON.stringify(value), ttlMs);
		} catch (error) {
			options.onError?.(error, key);
		}
		return value;
	}

	return cache;
}

/** `org:<id>:<parts>`: an org's keys share a prefix, so `delPrefix(orgKey(id))` drops them all. */
export function orgKey(orgId: string, ...parts: string[]): string {
	return ["org", orgId, ...parts].map(encodeURIComponent).join(":") + (parts.length ? "" : ":");
}

/** `user:<id>:<parts>`, the same for a user's keys. */
export function userKey(userId: string, ...parts: string[]): string {
	return ["user", userId, ...parts].map(encodeURIComponent).join(":") + (parts.length ? "" : ":");
}
