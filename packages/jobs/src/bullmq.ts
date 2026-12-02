import { onShutdown } from "@tatara/core";
import { Queue, Worker, type WorkerOptions } from "bullmq";
import type { Redis } from "ioredis";
import { JobCancelledError, type JobEnvelope } from "./define.ts";
import type { JobDriver, Outgoing } from "./driver.ts";
import type { Outcome } from "./runner.ts";

export interface BullmqDriverOptions {
	/** queue name; dead jobs go to `<name>-dead`, kept for inspection (e.g. in a Bull Board) */
	name: string;
	prefix: string;
	/** BullMQ needs maxRetriesPerRequest: null; `lazyRedis` gives one */
	redis: () => Redis;
	/** BullMQ's stall detection; a job that stalls past `maxStalledCount` goes to the dead-letter path */
	worker?: Pick<WorkerOptions, "lockDuration" | "stalledInterval" | "maxStalledCount">;
}

const KEEP = { removeOnComplete: 1000, removeOnFail: 5000 };
// in the live hash: cancelled while it ran (or before it was added), so it must not run or retry
const CANCELLED = "!";

// the attempt that just ran hands the job on: to the next attempt's id, or out of the hash.
// 0: it was cancelled meanwhile; -1: another attempt holds it
const HAND_ON = `local cur = redis.call("hget", KEYS[1], ARGV[1])
if cur == "${CANCELLED}" then redis.call("hdel", KEYS[1], ARGV[1]) return 0 end
if cur and cur ~= ARGV[2] then return -1 end
if ARGV[3] ~= "" then redis.call("hset", KEYS[1], ARGV[1], ARGV[3]) else redis.call("hdel", KEYS[1], ARGV[1]) end
return 1`;
const MARK_CANCELLED = `local cur = redis.call("hget", KEYS[1], ARGV[1])
if not cur or cur == "${CANCELLED}" then return false end
redis.call("hset", KEYS[1], ARGV[1], "${CANCELLED}")
return cur`;
const DROP_TOMBSTONE = `if redis.call("hget", KEYS[1], ARGV[1]) == "${CANCELLED}" then return redis.call("hdel", KEYS[1], ARGV[1]) end
return 0`;
// unique key value: "<job id> <ttl ms>"; done with a ttl keeps it that long, anything else frees it
const SETTLE_KEY = `local v = redis.call("get", KEYS[1])
if not v then return 0 end
local id, ttl = string.match(v, "^(%S+) (%d+)$")
if id ~= ARGV[1] then return 0 end
if ARGV[2] == "done" and tonumber(ttl) > 0 then redis.call("pexpire", KEYS[1], ttl) else redis.call("del", KEYS[1]) end
return 1`;

/**
 * Jobs in Redis through BullMQ. Each attempt is its own BullMQ job, so retries keep the envelope.
 * A hash maps each job to the BullMQ id of its current attempt, which is how `cancel` finds it.
 */
export function bullmqDriver(options: BullmqDriverOptions): JobDriver {
	const queues = new Map<string, Queue>();
	const live = `${options.prefix}:${options.name}:tatara:live`;
	const uniqueKey = (topic: string, key: string) =>
		`${options.prefix}:${options.name}:tatara:unique:${topic}:${key}`;
	// "-" because BullMQ ids may not contain ":"
	const bullId = (job: JobEnvelope) => `${job.id}-${job.attempt}`;
	const queue = (name: string) => {
		let q = queues.get(name);
		if (!q) {
			const created = new Queue(name, { connection: options.redis(), prefix: options.prefix });
			q = created;
			queues.set(name, created);
			onShutdown(`queue:${name}`, () => created.close(), { phase: "close" });
		}
		return q;
	};
	const add = async (jobs: Outgoing[], { track }: { track: boolean }) => {
		// before the add, or a fast job could finish before its entry exists and leave it behind
		if (track)
			await options
				.redis()
				.hset(live, Object.fromEntries(jobs.map(({ job }) => [job.id, bullId(job)])));
		await queue(options.name).addBulk(
			jobs.map(({ job, delayMs }) => ({
				name: job.topic,
				data: job,
				opts: { jobId: bullId(job), delay: delayMs, attempts: 1, ...KEEP },
			})),
		);
	};
	const settleKey = async (job: JobEnvelope, status: "done" | "free") => {
		if (job.key)
			await options.redis().eval(SETTLE_KEY, 1, uniqueKey(job.topic, job.key), job.id, status);
	};
	// jobs running in this process, so `cancel` here aborts them
	const runningHere = new Map<string, AbortController>();

	return {
		name: "bullmq",
		async send(jobs, executor) {
			if (executor !== undefined) {
				throw new Error(
					"BullMQ driver can't enqueue inside a transaction; use the Postgres driver or enqueue after commit",
				);
			}
			await add(jobs, { track: true });
		},
		async sendUnique(outgoing, { key, ttlMs = 0 }, executor) {
			if (executor !== undefined) {
				throw new Error(
					"BullMQ driver can't enqueue inside a transaction; use the Postgres driver or enqueue after commit",
				);
			}
			const redis = options.redis();
			const k = uniqueKey(outgoing.job.topic, key);
			// a key kept after success can expire between the two calls: try again
			for (let round = 0; round < 5; round++) {
				if ((await redis.set(k, `${outgoing.job.id} ${Math.floor(ttlMs)}`, "NX")) === "OK") {
					try {
						await add([outgoing], { track: true });
					} catch (error) {
						await settleKey(outgoing.job, "free");
						throw error;
					}
					return outgoing.job.id;
				}
				const held = await redis.get(k);
				if (held) return held.split(" ")[0] as string;
			}
			throw new Error(`Could not take or read unique key "${key}" for ${outgoing.job.topic}`);
		},
		async cancel(jobId) {
			const redis = options.redis();
			const current = (await redis.eval(MARK_CANCELLED, 1, live, jobId)) as string | null;
			if (!current) return false;
			runningHere.get(jobId)?.abort(new JobCancelledError(`Job ${jobId} was cancelled`));
			const bullJob = await queue(options.name).getJob(current);
			if (!bullJob) return true; // not added yet: the worker finds the tombstone and skips it
			try {
				await bullJob.remove();
			} catch {
				// running (locked by a worker): it finds the tombstone when it settles and won't retry
				return true;
			}
			await redis.eval(DROP_TOMBSTONE, 1, live, jobId);
			await settleKey(bullJob.data as JobEnvelope, "free");
			return true;
		},
		async consume(handle, { concurrency, logger }) {
			const settle = async (job: JobEnvelope, attemptId: string, outcome: Outcome) => {
				const next = outcome.status === "retry" ? { ...job, attempt: job.attempt + 1 } : undefined;
				const handed = (await options
					.redis()
					.eval(HAND_ON, 1, live, job.id, attemptId, next ? bullId(next) : "")) as number;
				if (handed === -1) return;
				if (next && outcome.status === "retry" && handed === 1)
					await add([{ job: next, delayMs: outcome.delayMs }], { track: false });
				else if (outcome.status === "done") await settleKey(job, "done");
				else await settleKey(job, "free");
				if (outcome.status === "dead")
					await queue(`${options.name}-dead`).add(
						job.topic,
						{ ...job, error: String(outcome.error) },
						{ jobId: bullId(job), removeOnComplete: false, removeOnFail: false },
					);
			};
			const worker = new Worker<JobEnvelope>(
				options.name,
				async (bullJob) => {
					const job = bullJob.data;
					const attemptId = bullJob.id ?? bullId(job);
					// jobs enqueued before the hash existed have no entry and run as before
					const current = await options.redis().hget(live, job.id);
					if (current === CANCELLED) return settle(job, attemptId, { status: "cancelled" });
					if (current && current !== attemptId) return;
					const controller = new AbortController();
					runningHere.set(job.id, controller);
					let outcome: Outcome;
					try {
						outcome = await handle(job, { signal: controller.signal });
					} finally {
						runningHere.delete(job.id);
					}
					await settle(job, attemptId, outcome);
				},
				{ ...options.worker, connection: options.redis(), prefix: options.prefix, concurrency },
			);
			worker.on("error", (err) => logger.error({ err }, "worker error"));
			// BullMQ fails a job that stalled too often without running the processor, so with
			// attempts: 1 it would sit in the failed set and never reach onDeadLetter
			const lost = new Set<Promise<void>>();
			worker.on("failed", (bullJob, err) => {
				if (!bullJob?.deferredFailure) return;
				const job = bullJob.data;
				const routed = handle(job, { lost: err })
					.then((outcome) => settle(job, bullJob.id ?? bullId(job), outcome))
					.catch((error: unknown) =>
						logger.error({ err: error, jobId: job.id }, "could not dead-letter a stalled job"),
					)
					.finally(() => lost.delete(routed));
				lost.add(routed);
			});
			return async () => {
				await worker.close();
				await Promise.all([...lost]);
			};
		},
	};
}
