import { randomUUID } from "node:crypto";
import { createLock, type Lock, type LockResult } from "@tatara/core";
import type { CacheStore } from "./store.ts";

export type { LockResult };

/** `lock` is `@tatara/core`'s `Lock`: anything that takes a lock takes a cache. */
export interface Cache extends Lock {
	get<T>(key: string): Promise<T | null>;
	/** the values of `keys` in order, null where absent; one round trip on Redis and Postgres */
	getMany<T>(keys: string[]): Promise<(T | null)[]>;
	/**
	 * `tags` file the entry under each tag: `invalidateTags` of any of them turns it into a miss, in
	 * every process sharing the store.
	 */
	set<T>(
		key: string,
		value: T,
		options?: { ttlMs?: number; tags?: readonly string[] },
	): Promise<void>;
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
	 * `fn()` runs keeps its result out of the cache, and later calls compute afresh. With `tags`, the
	 * result is filed under them, and an `invalidateTags` of one while `fn()` runs (here or in
	 * another process) keeps it out the same way.
	 */
	wrap<T>(
		key: string,
		ttlMs: number,
		fn: () => Promise<T>,
		options?: { tags?: readonly string[] },
	): Promise<T>;
	/**
	 * Every entry set or wrapped with one of `tags` reads as a miss from now on, in every process
	 * sharing the store. One write per tag, however many entries it has.
	 */
	invalidateTags(tags: readonly string[]): Promise<void>;
}

export interface CacheOptions {
	/** namespaces every key, e.g. the app name, so apps can share one Redis */
	prefix?: string;
	/** called when `wrap` falls back because the store failed (log it) */
	onError?: (error: unknown, key: string) => void;
	/**
	 * How long a tag's version lives once written (default 7 days). When it lapses, its entries read
	 * as misses: a cost of one recompute, never a stale hit.
	 */
	tagTtlMs?: number;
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

/** What a cache hit would return: a joined `wrap` caller can't change another caller's value. */
const copy = <T>(value: T): T =>
	value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);

interface Load {
	superseded: boolean;
	value: Promise<unknown>;
	tags?: readonly string[];
}

/**
 * A tagged entry: this marker, then `[versions, value]`. JSON never starts with it, so untagged
 * entries (and everything written before tags existed) read as before.
 */
const TAGGED = "\u0001";
type Versions = Record<string, string>;

function assertTags(tags: readonly string[] | undefined): readonly string[] | undefined {
	if (tags === undefined || tags.length === 0) return undefined;
	for (const tag of tags) if (!tag) throw new Error("Cache tags must not be empty");
	return [...new Set(tags)];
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

	const locks = createLock(
		{
			add: (key, value, ttlMs) => store.add(key, value, ttlMs),
			delIfEquals: (key, value) => store.delIfEquals(key, value),
			extendIfEquals: (key, value, ttlMs) => store.extendIfEquals(key, value, ttlMs),
		},
		{ prefix: k("lock:"), onError: options.onError },
	);
	const tagTtlMs = assertTtl(options.tagTtlMs) ?? 7 * 24 * 60 * 60 * 1000;
	const tagKey = (tag: string) => k(`__tag:${tag}`);
	/** each tag's current version; a tag never written (or lapsed) gets one now */
	const versionsOf = async (tags: readonly string[]): Promise<Versions> => {
		const entries = await Promise.all(
			tags.map(async (tag): Promise<[string, string]> => {
				const current = await store.get(tagKey(tag));
				if (current !== null) return [tag, current];
				const fresh = randomUUID();
				if (await store.add(tagKey(tag), fresh, tagTtlMs)) return [tag, fresh];
				return [tag, (await store.get(tagKey(tag))) ?? fresh];
			}),
		);
		return Object.fromEntries(entries);
	};
	const encode = (value: unknown, versions: Versions | undefined) =>
		versions ? TAGGED + JSON.stringify([versions, value]) : JSON.stringify(value);
	/** the stored value; a miss when it is missing or one of its tags moved on since it was set */
	const read = async <T>(raw: string | null): Promise<{ value: T } | null> => {
		if (raw === null) return null;
		if (!raw.startsWith(TAGGED)) return { value: JSON.parse(raw) as T };
		const [versions, value] = JSON.parse(raw.slice(TAGGED.length)) as [Versions, T];
		const tags = Object.keys(versions);
		const current = await Promise.all(tags.map((tag) => store.get(tagKey(tag))));
		return tags.every((tag, i) => current[i] === versions[tag]) ? { value } : null;
	};
	const decode = async <T>(raw: string | null): Promise<T | null> =>
		(await read<T>(raw))?.value ?? null;

	const cache: Cache = {
		async get(key) {
			return decode(await store.get(k(key)));
		},
		async getMany<T>(keys: string[]): Promise<(T | null)[]> {
			if (keys.length === 0) return [];
			const full = keys.map(k);
			const raw = store.getMany
				? await store.getMany(full)
				: await Promise.all(full.map((key) => store.get(key)));
			return Promise.all(raw.map((value) => decode<T>(value ?? null)));
		},
		async set(key, value, opts) {
			const full = k(key);
			const ttlMs = assertTtl(opts?.ttlMs);
			const tags = assertTags(opts?.tags);
			supersede(full);
			await store.set(full, encode(value, tags && (await versionsOf(tags))), ttlMs);
		},
		async add(key, value, opts) {
			return store.add(k(key), JSON.stringify(value), assertTtl(opts?.ttlMs));
		},
		async take(key) {
			supersede(k(key));
			return decode(await store.take(k(key)));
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
		async invalidateTags(tags) {
			const unique = assertTags(tags);
			if (!unique) return;
			const gone = new Set(unique);
			for (const [full, load] of [...inflight])
				if (load.tags?.some((tag) => gone.has(tag))) supersede(full);
			await Promise.all(unique.map((tag) => store.set(tagKey(tag), randomUUID(), tagTtlMs)));
		},
		async wrap<T>(
			key: string,
			ttlMs: number,
			fn: () => Promise<T>,
			wrapOptions?: { tags?: readonly string[] },
		): Promise<T> {
			assertTtl(ttlMs);
			const tags = assertTags(wrapOptions?.tags);
			const full = k(key);
			const running = inflight.get(full);
			if (running) return copy(await (running.value as Promise<T>));
			const entry: Load = { superseded: false, value: Promise.resolve(), tags };
			entry.value = load(key, ttlMs, fn, entry).finally(() => {
				if (inflight.get(full) === entry) inflight.delete(full);
			});
			inflight.set(full, entry);
			return entry.value as Promise<T>;
		},
		async lock(key, ttlMs, fn, lockOptions) {
			assertTtl(ttlMs);
			return locks.lock(key, ttlMs, fn, lockOptions);
		},
	};

	async function load<T>(
		key: string,
		ttlMs: number,
		fn: () => Promise<T>,
		entry: Load,
	): Promise<T> {
		let cached: { value: T } | null = null;
		let versions: Versions | undefined;
		try {
			cached = await read<T>(await store.get(k(key)));
			// read before fn() runs: an invalidation while it runs moves a tag past these, elsewhere too
			if (cached === null && entry.tags) versions = await versionsOf(entry.tags);
		} catch (error) {
			options.onError?.(error, key);
			return fn();
		}
		if (cached !== null) return cached.value;
		const value = await fn();
		// invalidated while it ran: what it computed may predate the write that invalidated it
		if (entry.superseded) return value;
		try {
			await store.set(k(key), encode(value, versions), ttlMs);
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
