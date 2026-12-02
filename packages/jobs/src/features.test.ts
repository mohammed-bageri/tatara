import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { Kafka, logLevel } from "kafkajs";
import pg from "pg";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { bullmqDriver } from "./bullmq.ts";
import {
	createJobs,
	defineConsumer,
	inlineDriver,
	type JobDriver,
	JobTimeoutError,
	processJob,
	startWorker,
	UnsupportedJobFeatureError,
} from "./index.ts";
import { kafkaDriver } from "./kafka.ts";
import { postgresDriver } from "./postgres.ts";

const logger = pino({ level: "silent" });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, ms = 15_000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("timed out waiting");
		await wait(20);
	}
}

/** Consumers for unique keys, cancel and timeouts; each records what it saw. */
function consumers() {
	const seen: { topic: string; data: unknown; attempt: number }[] = [];
	const aborted: { attempt: number; reason: unknown }[] = [];
	const started: number[] = [];
	const deadLetters: unknown[] = [];
	const flaky = { failuresLeft: 0 };
	const list = [
		defineConsumer({
			topic: "f.note",
			description: "records the note",
			schema: z.object({ n: z.string() }),
			attempts: 3,
			backoffMs: 10,
			async handle(data, ctx) {
				if (flaky.failuresLeft-- > 0) throw new Error("boom");
				seen.push({ topic: "f.note", data, attempt: ctx.attempt });
			},
			async onDeadLetter(data) {
				deadLetters.push(data);
			},
		}),
		defineConsumer({
			topic: "f.slow",
			description: "hangs on its first attempt until the signal aborts",
			schema: z.object({}),
			attempts: 2,
			backoffMs: 10,
			timeoutMs: 200,
			async handle(data, ctx) {
				if (ctx.attempt === 1)
					await new Promise<void>((resolve) =>
						ctx.signal.addEventListener("abort", () => {
							aborted.push({ attempt: ctx.attempt, reason: ctx.signal.reason });
							resolve();
						}),
					);
				else seen.push({ topic: "f.slow", data, attempt: ctx.attempt });
			},
		}),
		defineConsumer({
			topic: "f.blocking",
			description: "runs until its signal aborts",
			schema: z.object({}),
			attempts: 3,
			backoffMs: 10,
			async handle(_data, ctx) {
				started.push(ctx.attempt);
				await new Promise<void>((_, reject) =>
					ctx.signal.addEventListener("abort", () => {
						aborted.push({ attempt: ctx.attempt, reason: ctx.signal.reason });
						reject(ctx.signal.reason);
					}),
				);
			},
		}),
	] as const;
	return { list, seen, aborted, started, deadLetters, flaky };
}

const closers: (() => Promise<unknown>)[] = [];
afterAll(async () => {
	for (const close of closers.reverse()) await close().catch(() => {});
}, 60_000);

const REDIS_URL = process.env.TATARA_TEST_REDIS_URL;
const KAFKA_BROKERS = process.env.TATARA_TEST_KAFKA_BROKERS;
const BASE_DATABASE_URL = process.env.TATARA_TEST_DATABASE_URL;
// a database of its own: workers in other test files would claim these topics from a shared table
let DATABASE_URL: string | undefined;
beforeAll(async () => {
	if (!BASE_DATABASE_URL) return;
	const url = new URL(BASE_DATABASE_URL);
	const name = `${url.pathname.slice(1)}_job_features`;
	const admin = new pg.Client({ connectionString: BASE_DATABASE_URL });
	await admin.connect();
	try {
		const found = await admin.query("select 1 from pg_database where datname = $1", [name]);
		if (found.rowCount === 0) await admin.query(`create database "${name}"`);
	} finally {
		await admin.end();
	}
	url.pathname = `/${name}`;
	DATABASE_URL = url.toString();
});

let pool: pg.Pool | undefined;
const pgPool = () => {
	if (!pool) {
		const created = new pg.Pool({ connectionString: DATABASE_URL, max: 12 });
		pool = created;
		closers.push(() => created.end());
	}
	return pool;
};

type Make = (c: ReturnType<typeof consumers>["list"]) => JobDriver;
const drivers: [string, Make | undefined][] = [
	["inline", (list) => inlineDriver({ consumers: list, logger, retryDelay: () => 10 })],
	[
		"bullmq",
		REDIS_URL
			? () => {
					const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
					closers.push(() => redis.quit());
					return bullmqDriver({
						name: `f-${randomUUID()}`,
						prefix: "tatara-test",
						redis: () => redis,
					});
				}
			: undefined,
	],
	["postgres", BASE_DATABASE_URL ? () => postgresDriver({ db: pgPool(), pollMs: 50 }) : undefined],
];

describe.skipIf(!KAFKA_BROKERS)("the kafka driver", { timeout: 60_000 }, () => {
	it("aborts an attempt past the consumer's timeoutMs and retries it", async () => {
		const c = consumers();
		const driver = kafkaDriver({
			kafka: new Kafka({
				brokers: (KAFKA_BROKERS as string).split(","),
				logLevel: logLevel.NOTHING,
			}),
			topic: `f-${randomUUID()}`,
			groupId: `g-${randomUUID()}`,
		});
		const stop = await startWorker({ driver, consumers: c.list, concurrency: 2, logger });
		onTestFinished(stop);
		await createJobs({ driver, consumers: c.list }).enqueue("f.slow", {});
		await until(() => c.seen.length === 1, 45_000);
		expect(c.seen[0]?.attempt).toBe(2);
		expect(c.aborted[0]?.reason).toBeInstanceOf(JobTimeoutError);
	});
});

for (const [name, make] of drivers) {
	describe.skipIf(!make)(`the ${name} driver`, { timeout: 30_000 }, () => {
		async function started() {
			const c = consumers();
			const driver = (make as Make)(c.list);
			const stop = await startWorker({ driver, consumers: c.list, concurrency: 4, logger });
			onTestFinished(stop);
			return { ...c, jobs: createJobs({ driver, consumers: c.list }) };
		}
		const notes = (seen: { data: unknown }[]) => seen.map((s) => (s.data as { n: string }).n);

		it("stores one job per key while it waits, then frees the key once it ran", async () => {
			const { jobs, seen } = await started();
			const key = randomUUID();
			const first = await jobs.enqueue("f.note", { n: "a" }, { delayMs: 300, unique: { key } });
			expect(await jobs.enqueue("f.note", { n: "b" }, { unique: { key } })).toBe(first);
			const other = await jobs.enqueue("f.note", { n: "c" }, { unique: { key: randomUUID() } });
			expect(other).not.toBe(first);
			await until(() => seen.length === 2);
			expect(notes(seen).sort()).toEqual(["a", "c"]);
			await wait(100);
			const again = await jobs.enqueue("f.note", { n: "d" }, { unique: { key } });
			expect(again).not.toBe(first);
			await until(() => seen.length === 3);
		});

		it("scopes a key to its topic", async () => {
			const { jobs } = await started();
			const key = randomUUID();
			const note = await jobs.enqueue("f.note", { n: "a" }, { delayMs: 300, unique: { key } });
			const slow = await jobs.enqueue("f.slow", {}, { delayMs: 300, unique: { key } });
			expect(slow).not.toBe(note);
			await jobs.cancel(note);
			await jobs.cancel(slow);
		});

		it("keeps the key through retries, and for its ttl after success", async () => {
			const { jobs, seen, flaky } = await started();
			flaky.failuresLeft = 1;
			const key = randomUUID();
			const first = await jobs.enqueue("f.note", { n: "a" }, { unique: { key, ttlMs: 1500 } });
			await until(() => seen.length === 1);
			expect(seen[0]?.attempt).toBe(2);
			expect(await jobs.enqueue("f.note", { n: "b" }, { unique: { key, ttlMs: 1500 } })).toBe(
				first,
			);
			await wait(1700);
			expect(await jobs.enqueue("f.note", { n: "c" }, { unique: { key } })).not.toBe(first);
			await until(() => seen.length === 2);
		});

		it("frees the key of a job that died", async () => {
			const { jobs, flaky, deadLetters, seen } = await started();
			flaky.failuresLeft = 99;
			const key = randomUUID();
			const first = await jobs.enqueue("f.note", { n: "a" }, { unique: { key, ttlMs: 60_000 } });
			await until(() => deadLetters.length === 1);
			await wait(100);
			flaky.failuresLeft = 0;
			expect(await jobs.enqueue("f.note", { n: "b" }, { unique: { key } })).not.toBe(first);
			// run it here, or the next test's worker takes it from the shared table
			await until(() => seen.length === 1);
		});

		it("cancels a waiting job, which then never runs and frees its key", async () => {
			const { jobs, seen } = await started();
			const key = randomUUID();
			const id = await jobs.enqueue("f.note", { n: "a" }, { delayMs: 400, unique: { key } });
			expect(await jobs.cancel(id)).toBe(true);
			expect(await jobs.cancel(id)).toBe(false);
			expect(await jobs.cancel(randomUUID())).toBe(false);
			const next = await jobs.enqueue("f.note", { n: "b" }, { unique: { key } });
			expect(next).not.toBe(id);
			await until(() => seen.length === 1);
			await wait(600);
			expect(notes(seen)).toEqual(["b"]);
		});

		it("cancels a running job: aborts its signal and doesn't retry it", async () => {
			const { jobs, started: runs, aborted } = await started();
			const id = await jobs.enqueue("f.blocking", {});
			await until(() => runs.length === 1);
			expect(await jobs.cancel(id)).toBe(true);
			await until(() => aborted.length === 1);
			await wait(400);
			expect(runs).toEqual([1]);
			expect(await jobs.cancel(id)).toBe(false);
		});

		it("aborts an attempt past the consumer's timeoutMs and retries it", async () => {
			const { jobs, seen, aborted } = await started();
			const sent = Date.now();
			await jobs.enqueue("f.slow", {});
			await until(() => seen.length === 1);
			expect(seen[0]?.attempt).toBe(2);
			expect(Date.now() - sent).toBeGreaterThanOrEqual(190);
			expect(aborted).toHaveLength(1);
			expect(aborted[0]?.reason).toBeInstanceOf(JobTimeoutError);
		});
	});
}

describe.skipIf(!BASE_DATABASE_URL)(
	"the postgres driver with unique keys",
	{
		timeout: 30_000,
	},
	() => {
		it("stores one job for concurrent enqueues of a key", async () => {
			const c = consumers();
			const jobs = createJobs({ driver: postgresDriver({ db: pgPool() }), consumers: c.list });
			const key = randomUUID();
			const ids = await Promise.all(
				Array.from({ length: 10 }, (_, i) =>
					jobs.enqueue("f.note", { n: String(i) }, { delayMs: 60_000, unique: { key } }),
				),
			);
			expect(new Set(ids).size).toBe(1);
			const { rows } = await pgPool().query(
				"select count(*)::int as n from tatara.jobs where unique_key = $1",
				[key],
			);
			expect(rows[0].n).toBe(1);
			expect(await jobs.cancel(ids[0] as string)).toBe(true);
		});

		it("takes the key in the caller's transaction: a rollback frees it", async () => {
			const c = consumers();
			const jobs = createJobs({ driver: postgresDriver({ db: pgPool() }), consumers: c.list });
			const key = randomUUID();
			const client = await pgPool().connect();
			let rolledBack: string;
			try {
				await client.query("begin");
				rolledBack = await jobs.enqueue(
					"f.note",
					{ n: "a" },
					{ executor: client, delayMs: 60_000, unique: { key } },
				);
				await client.query("rollback");
			} finally {
				client.release();
			}
			const kept = await jobs.enqueue("f.note", { n: "b" }, { delayMs: 60_000, unique: { key } });
			expect(kept).not.toBe(rolledBack);
			expect(await jobs.cancel(kept)).toBe(true);
		});

		it("aborts a job cancelled from another process at its next claim renewal", async () => {
			const c = consumers();
			const worker = postgresDriver({ db: pgPool(), pollMs: 50, visibilityMs: 300 });
			const stop = await startWorker({ driver: worker, consumers: c.list, concurrency: 2, logger });
			onTestFinished(stop);
			const api = createJobs({ driver: postgresDriver({ db: pgPool() }), consumers: c.list });
			const id = await api.enqueue("f.blocking", {});
			await until(() => c.started.length === 1);
			expect(await api.cancel(id)).toBe(true);
			await until(() => c.aborted.length === 1, 2000);
			await wait(300);
			expect(c.started).toEqual([1]);
		});
	},
);

describe.skipIf(!REDIS_URL)("the bullmq driver with unique keys", { timeout: 30_000 }, () => {
	it("stores one job for concurrent enqueues of a key", async () => {
		const c = consumers();
		const redis = new Redis(REDIS_URL as string, { maxRetriesPerRequest: null });
		closers.push(() => redis.quit());
		const driver = bullmqDriver({
			name: `f-${randomUUID()}`,
			prefix: "tatara-test",
			redis: () => redis,
		});
		const jobs = createJobs({ driver, consumers: c.list });
		const key = randomUUID();
		const ids = await Promise.all(
			Array.from({ length: 10 }, (_, i) =>
				jobs.enqueue("f.note", { n: String(i) }, { delayMs: 60_000, unique: { key } }),
			),
		);
		expect(new Set(ids).size).toBe(1);
		expect(await jobs.cancel(ids[0] as string)).toBe(true);
	});

	it("doesn't retry a job cancelled while it ran in another process", async () => {
		const c = consumers();
		const redis = new Redis(REDIS_URL as string, { maxRetriesPerRequest: null });
		closers.push(() => redis.quit());
		const name = `f-${randomUUID()}`;
		let release: (() => void) | undefined;
		const gate = [
			defineConsumer({
				topic: "f.gate",
				description: "fails once released",
				schema: z.object({}),
				attempts: 3,
				backoffMs: 10,
				async handle(_data, ctx) {
					c.started.push(ctx.attempt);
					await new Promise<void>((resolve) => {
						release = resolve;
					});
					throw new Error("failed after cancel");
				},
			}),
		] as const;
		const worker = bullmqDriver({ name, prefix: "tatara-test", redis: () => redis });
		const stop = await startWorker({ driver: worker, consumers: gate, concurrency: 1, logger });
		onTestFinished(stop);
		const api = createJobs({
			driver: bullmqDriver({ name, prefix: "tatara-test", redis: () => redis }),
			consumers: gate,
		});
		const id = await api.enqueue("f.gate", {});
		await until(() => c.started.length === 1);
		expect(await api.cancel(id)).toBe(true);
		release?.();
		await wait(500);
		expect(c.started).toEqual([1]);
		expect(await api.cancel(id)).toBe(false);
	});
});

describe("drivers without unique keys or cancel", () => {
	it("reject them on Kafka before storing anything", async () => {
		const c = consumers();
		const driver = kafkaDriver({
			kafka: new Kafka({ brokers: ["127.0.0.1:1"], logLevel: logLevel.NOTHING }),
			topic: "t",
			groupId: "g",
		});
		const jobs = createJobs({ driver, consumers: c.list });
		await expect(
			jobs.enqueue("f.note", { n: "a" }, { unique: { key: "k" } }),
		).rejects.toBeInstanceOf(UnsupportedJobFeatureError);
		await expect(jobs.cancel("id")).rejects.toBeInstanceOf(UnsupportedJobFeatureError);
	});

	it("reject an empty key or a negative ttl", async () => {
		const c = consumers();
		const jobs = createJobs({
			driver: inlineDriver({ consumers: c.list, logger }),
			consumers: c.list,
		});
		await expect(jobs.enqueue("f.note", { n: "a" }, { unique: { key: "" } })).rejects.toThrow(
			/must not be empty/,
		);
		await expect(
			jobs.enqueue("f.note", { n: "a" }, { unique: { key: "k", ttlMs: -1 } }),
		).rejects.toThrow(/ttlMs/);
	});
});

describe("processJob", () => {
	it("gives the handler a signal when the test passes none", async () => {
		let signal: AbortSignal | undefined;
		const list = [
			defineConsumer({
				topic: "f.signal",
				description: "keeps its signal",
				schema: z.object({}),
				async handle(_data, ctx) {
					signal = ctx.signal;
				},
			}),
		];
		await processJob(list, "f.signal", {}, { logger, jobId: "t", attempt: 1 });
		expect(signal?.aborted).toBe(false);
	});
});
