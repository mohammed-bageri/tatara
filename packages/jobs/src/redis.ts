import { createLock, type Lock, onShutdown } from "@tatara/core";
import { Redis } from "ioredis";

/** A shared connection, opened on first call and closed on shutdown (BullMQ needs maxRetriesPerRequest: null). */
export function lazyRedis(url: string): () => Redis {
	let client: Redis | undefined;
	return () => {
		if (!client) {
			const connection = new Redis(url, { maxRetriesPerRequest: null });
			client = connection;
			onShutdown(
				"redis",
				async () => {
					await connection.quit();
				},
				{ phase: "close" },
			);
		}
		return client;
	};
}

const DEL_IF_EQUALS = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
const EXTEND_IF_EQUALS = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;

type LockClient = Pick<Redis, "set" | "eval">;

/** `@tatara/core`'s `Lock` over Redis, under `lock:<key>` (the keys `withLock` uses). */
export function redisLock(redis: LockClient): Lock {
	return createLock(
		{
			add: async (key, value, ttlMs) => (await redis.set(key, value, "PX", ttlMs, "NX")) === "OK",
			delIfEquals: async (key, value) => (await redis.eval(DEL_IF_EQUALS, 1, key, value)) === 1,
			extendIfEquals: async (key, value, ttlMs) =>
				(await redis.eval(EXTEND_IF_EQUALS, 1, key, value, ttlMs)) === 1,
		},
		{ prefix: "lock:" },
	);
}

/**
 * Runs `fn` only if this process wins the lock; returns false when another holder has it. With
 * `renew`, the lock is extended while `fn` runs; `fn`'s signal aborts if it is lost anyway.
 */
export async function withLock(
	redis: LockClient,
	key: string,
	ttlMs: number,
	fn: (signal: AbortSignal) => Promise<void>,
	options?: { renew?: boolean },
): Promise<boolean> {
	return (await redisLock(redis).lock(key, ttlMs, fn, options)).acquired;
}
