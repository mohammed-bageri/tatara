import { randomUUID } from "node:crypto";

export type LockResult<T> = { acquired: true; value: T } | { acquired: false };

/** Mutual exclusion across processes; `cache` from `@tatara/cache` is one. */
export interface Lock {
	/**
	 * Runs `fn` only while holding the lock, released after; another holder means not acquired.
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

/** The atomic operations a lock is built on (a cache store has them). */
export interface LockStore {
	/** sets only when the key is absent (or expired); true when this call set it */
	add(key: string, value: string, ttlMs: number): Promise<boolean>;
	/** deletes the key only while it still holds `value` */
	delIfEquals(key: string, value: string): Promise<boolean>;
	/** resets the key's expiry only while it still holds `value` */
	extendIfEquals(key: string, value: string, ttlMs: number): Promise<boolean>;
}

export interface LockOptions {
	/** put before every key in the store, e.g. "lock:" */
	prefix?: string;
	/** a renewal that failed (not one that found the lock lost); the lock is tried again next time */
	onError?: (error: unknown, key: string) => void;
}

/** A `Lock` over a store: a random token per holder, so only the holder releases or renews it. */
export function createLock(store: LockStore, options: LockOptions = {}): Lock {
	const prefix = options.prefix ?? "";
	return {
		async lock(key, ttlMs, fn, lockOptions) {
			if (!(Number.isInteger(ttlMs) && ttlMs > 0))
				throw new Error(`Lock TTLs are positive whole milliseconds, got ${ttlMs}`);
			const storeKey = prefix + key;
			const token = randomUUID();
			if (!(await store.add(storeKey, token, ttlMs))) return { acquired: false };
			const lost = new AbortController();
			const renewal = lockOptions?.renew
				? setInterval(
						() => {
							store.extendIfEquals(storeKey, token, ttlMs).then(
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
				await store.delIfEquals(storeKey, token);
			}
		},
	};
}
