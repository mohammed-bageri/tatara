import type { CoreLogger } from "@tatara/core";
import type { JobEnvelope } from "./define.ts";
import type { JobHandler } from "./runner.ts";

export interface Outgoing {
	job: JobEnvelope;
	/** how long before the job may run (0: now) */
	delayMs: number;
}

/** `enqueue(…, { unique })`: one job per topic and key while it waits or runs, and `ttlMs` after it succeeded. */
export interface UniqueKey {
	key: string;
	/** keep the key this long after the job succeeded (default 0: free once it's done) */
	ttlMs?: number;
}

/** Where jobs wait and how they reach a worker. Retries and dead letters come back through `handle`. */
export interface JobDriver {
	readonly name: string;
	/** `send` writes in the caller's transaction when given one as `executor` (Postgres) */
	readonly transactional?: boolean;
	/**
	 * Stores jobs. `executor` is the caller's transaction, for drivers that can write in it (Postgres):
	 * the job then exists exactly when the caller's own writes commit.
	 */
	send(jobs: Outgoing[], executor?: unknown): Promise<void>;
	/** Delivers jobs to `handle` until the returned function stops it (in-flight jobs finish first). */
	consume(
		handle: JobHandler,
		options: { concurrency: number; logger: CoreLogger },
	): Promise<() => Promise<void>>;
	/**
	 * Stores the job unless another with its topic and key waits, runs or finished within its ttl;
	 * returns the id holding the key. Drivers without it reject `unique` in `enqueue`.
	 */
	sendUnique?(job: Outgoing, unique: UniqueKey, executor?: unknown): Promise<string>;
	/** Removes a waiting job, or stops a running one from retrying; false when no such job waits or runs. */
	cancel?(jobId: string): Promise<boolean>;
}
