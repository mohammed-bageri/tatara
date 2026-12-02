import { JobCancelledError, type JobEnvelope } from "./define.ts";
import type { JobDriver, Outgoing } from "./driver.ts";

/** Anything with pg's `query`: a `pg.Pool`, or the caller's transaction wrapped to look like one. */
export interface Queryable {
	query(text: string, values?: unknown[]): Promise<{ rows?: Record<string, unknown>[] } | unknown>;
}

/** A dedicated connection for LISTEN: what `pg.Pool#connect` returns. */
interface ListenClient {
	query(text: string): Promise<unknown>;
	on(event: "notification", listener: () => void): unknown;
	on(event: "error", listener: (error: Error) => void): unknown;
	on(event: "end", listener: () => void): unknown;
	release(error?: Error | boolean): void;
}

export interface PostgresDriverOptions {
	/** a pool for the worker and for jobs sent outside a transaction */
	db: Queryable;
	/**
	 * how often an idle worker looks for due jobs without notifications (default 500ms): when
	 * `db` cannot `connect()` a listener, or while the listener is down
	 */
	pollMs?: number;
	/**
	 * With a pool (`db.connect()`), workers LISTEN and a sent job wakes them when its transaction
	 * commits (default true). False: polling only.
	 */
	listen?: boolean;
	/** while listening, an idle worker still looks this often, or when a delayed job is due (default 5s) */
	idlePollMs?: number;
	/** how long a claimed job stays hidden from other workers; a worker that dies frees it after (default 5 min) */
	visibilityMs?: number;
	/** dead jobs older than this are deleted by the workers, hourly (default 30 days; null keeps them) */
	deadRetentionMs?: number | null;
}

/** The Postgres driver, plus `purge` to run the dead-job cleanup yourself. */
export interface PostgresDriver extends JobDriver {
	/** deletes dead jobs older than `deadRetentionMs`; returns how many */
	purge(): Promise<number>;
}

const CHANNEL = "tatara_jobs";
const PURGE_EVERY_MS = 60 * 60 * 1000;
const PURGE_BATCH = 1000;

// its own schema: ORM migrations and the test reset look at "public" and never see it
const TABLE = "tatara.jobs";
// unique keys: a row per topic and key, held by job_id until it settles (expires_at: kept after success)
const KEYS = "tatara.job_keys";

interface Row {
	id: string;
	topic: string;
	data: unknown;
	org_id: string | null;
	request_id: string | null;
	attempt: number;
	max_attempts: number;
	enqueued_at: Date | string;
	claim_token: string;
	unique_key: string | null;
	meta: Record<string, string> | null;
}

const toJob = (row: Row): JobEnvelope => ({
	id: row.id,
	topic: row.topic,
	data: row.data,
	orgId: row.org_id,
	requestId: row.request_id,
	attempt: row.attempt,
	maxAttempts: row.max_attempts,
	enqueuedAt: new Date(row.enqueued_at).toISOString(),
	...(row.unique_key ? { key: row.unique_key } : {}),
	...(row.meta ? { meta: row.meta } : {}),
});

const rowsOf = (result: unknown) => ((result as { rows?: Row[] }).rows ?? []) as Row[];
const rowCount = (result: unknown) => (result as { rowCount?: number | null }).rowCount ?? 0;

/**
 * Jobs in a Postgres table claimed with SKIP LOCKED. Sent with the caller's transaction as
 * `executor`, a job is a transactional outbox entry: it exists exactly when the caller's writes do.
 * Dead jobs stay in the table (`dead_at`, `last_error`) for `deadRetentionMs`. A send notifies
 * listening workers on commit, so they don't wait for the next poll.
 */
export function postgresDriver(options: PostgresDriverOptions): PostgresDriver {
	const { db } = options;
	let ready: Promise<void> | undefined;
	const ensure = () => {
		ready ??= (async () => {
			try {
				await db.query("create schema if not exists tatara");
				await db.query(`create table if not exists ${TABLE} (
					id text primary key,
					topic text not null,
					data jsonb not null,
					org_id text,
					request_id text,
					attempt integer not null,
					max_attempts integer not null,
					enqueued_at timestamptz not null,
					run_at timestamptz not null,
					locked_until timestamptz,
					claim_token text,
					dead_at timestamptz,
					last_error text
				)`);
				await db.query(`alter table ${TABLE} add column if not exists claim_token text`);
				await db.query(`alter table ${TABLE} add column if not exists request_id text`);
				await db.query(`alter table ${TABLE} add column if not exists unique_key text`);
				await db.query(`alter table ${TABLE} add column if not exists meta jsonb`);
				await db.query(`create table if not exists ${KEYS} (
					topic text not null,
					key text not null,
					job_id text not null,
					ttl_ms bigint not null,
					expires_at timestamptz,
					primary key (topic, key)
				)`);
				await db.query(
					`create index if not exists jobs_due on ${TABLE} (run_at) where dead_at is null`,
				);
				await db.query(
					`create index if not exists jobs_dead on ${TABLE} (dead_at) where dead_at is not null`,
				);
			} catch (error) {
				// another process created it first: "if not exists" still races on the catalog
				if (!["23505", "42P06", "42P07"].includes((error as { code?: string }).code ?? "")) {
					ready = undefined;
					throw error;
				}
			}
		})();
		return ready;
	};

	// done: keep the key for its ttl (dropping keys that ran out); dead: free it
	const settleKey = async (job: JobEnvelope, status: "done" | "dead") => {
		await db.query(
			status === "done"
				? `with kept as (
						update ${KEYS} set expires_at = now() + ttl_ms * interval '1 millisecond'
						where topic = $1 and key = $2 and job_id = $3 and ttl_ms > 0
					), expired as (
						delete from ${KEYS} where ctid in (select ctid from ${KEYS} where expires_at < now() limit 100)
					)
					delete from ${KEYS} where topic = $1 and key = $2 and job_id = $3 and ttl_ms = 0`
				: `delete from ${KEYS} where topic = $1 and key = $2 and job_id = $3`,
			[job.topic, job.key, job.id],
		);
	};
	const insert = async (jobs: Outgoing[], executor: unknown) => {
		const values: unknown[] = [];
		const rows = jobs.map(({ job, delayMs }) => {
			const at = values.length;
			values.push(
				job.id,
				job.topic,
				JSON.stringify(job.data),
				job.orgId,
				job.requestId ?? null,
				job.attempt,
				job.maxAttempts,
				job.enqueuedAt,
				delayMs,
				job.key ?? null,
				job.meta ? JSON.stringify(job.meta) : null,
			);
			const p = (n: number) => `$${at + n}`;
			return `(${p(1)}, ${p(2)}, ${p(3)}::jsonb, ${p(4)}, ${p(5)}, ${p(6)}, ${p(7)}, ${p(8)}::timestamptz, now() + ${p(9)}::bigint * interval '1 millisecond', ${p(10)}, ${p(11)}::jsonb)`;
		});
		// NOTIFY is transactional: listeners hear it when the caller's transaction commits
		values.push(CHANNEL);
		await ((executor as Queryable | undefined) ?? db).query(
			`with inserted as (
				insert into ${TABLE} (id, topic, data, org_id, request_id, attempt, max_attempts, enqueued_at, run_at, unique_key, meta)
				values ${rows.join(", ")} returning 1
			)
			select pg_notify($${values.length}, '') where exists (select 1 from inserted)`,
			values,
		);
	};
	// jobs running in this process, so `cancel` here aborts them at once instead of at the next renewal
	const runningHere = new Map<string, AbortController>();
	const deadRetentionMs =
		options.deadRetentionMs === undefined ? 30 * 24 * 60 * 60 * 1000 : options.deadRetentionMs;

	async function purge(): Promise<number> {
		if (deadRetentionMs === null) return 0;
		await ensure();
		let total = 0;
		for (;;) {
			// in batches: one huge statement would hold its locks and bloat one transaction
			const result = (await db.query(
				`delete from ${TABLE} where id in (
					select id from ${TABLE} where dead_at < now() - $1::bigint * interval '1 millisecond' limit $2
				)`,
				[deadRetentionMs, PURGE_BATCH],
			)) as { rowCount?: number | null };
			const n = result.rowCount ?? 0;
			total += n;
			if (n < PURGE_BATCH) return total;
		}
	}

	return {
		name: "postgres",
		transactional: true,
		async send(jobs, executor) {
			if (jobs.length === 0) return;
			await ensure();
			await insert(jobs, executor);
		},
		async sendUnique(outgoing, { key, ttlMs = 0 }, executor) {
			await ensure();
			const q = (executor as Queryable | undefined) ?? db;
			const { job } = outgoing;
			// read committed: a holder that committed while this waited on the key isn't in this
			// statement's snapshot, so the select finds nothing and the next round sees it
			for (let round = 0; round < 5; round++) {
				const [row] = rowsOf(
					await q.query(
						`with taken as (
							insert into ${KEYS} as k (topic, key, job_id, ttl_ms) values ($1, $2, $3, $4)
							on conflict (topic, key) do update set job_id = excluded.job_id, ttl_ms = excluded.ttl_ms, expires_at = null
							where k.expires_at is not null and k.expires_at <= now()
							returning job_id
						)
						select job_id, true as taken from taken
						union all
						select job_id, false from ${KEYS} where topic = $1 and key = $2 and not exists (select 1 from taken)`,
						[job.topic, key, job.id, Math.floor(ttlMs)],
					),
				) as unknown as { job_id: string; taken: boolean }[];
				if (!row) continue;
				if (!row.taken) return row.job_id;
				await insert([outgoing], executor);
				return job.id;
			}
			throw new Error(`Could not take or read unique key "${key}" for ${job.topic}`);
		},
		async cancel(jobId) {
			await ensure();
			const [row] = rowsOf(
				await db.query(
					`with gone as (
						delete from ${TABLE} where id = $1 and dead_at is null returning id, topic, unique_key
					), freed as (
						delete from ${KEYS} k using gone where k.topic = gone.topic and k.key = gone.unique_key and k.job_id = gone.id
					)
					select count(*)::int as n from gone`,
					[jobId],
				),
			) as unknown as { n: number }[];
			const found = (row?.n ?? 0) > 0;
			if (found) runningHere.get(jobId)?.abort(new JobCancelledError(`Job ${jobId} was cancelled`));
			return found;
		},
		purge,
		async consume(handle, { concurrency, logger }) {
			await ensure();
			const pollMs = options.pollMs ?? 500;
			const idlePollMs = options.idlePollMs ?? 5000;
			const visibilityMs = options.visibilityMs ?? 5 * 60 * 1000;
			const inFlight = new Set<Promise<void>>();
			let running = true;
			let wake: (() => void) | undefined;
			let nextPurge = Date.now();
			// a notification that lands before the worker sleeps must not wait out the sleep
			let notified = false;

			// LISTEN on a connection of its own; while it is down, the worker polls every pollMs
			const pool = db as Queryable & { connect?: () => Promise<ListenClient> };
			const canListen = options.listen !== false && typeof pool.connect === "function";
			let listener: ListenClient | undefined;
			let connecting: Promise<void> | undefined;
			let retryListenAt = 0;
			const dropListener = (error?: Error) => {
				const client = listener;
				listener = undefined;
				retryListenAt = Date.now() + idlePollMs;
				if (error) logger.warn({ err: error }, "job notifications lost; polling until reconnected");
				try {
					client?.release(error ?? true);
				} catch {}
			};
			const startListening = () => {
				if (!canListen || listener || connecting || !running || Date.now() < retryListenAt) return;
				connecting = (async () => {
					let client: ListenClient | undefined;
					try {
						client = await (pool.connect as () => Promise<ListenClient>)();
						const self = client;
						self.on("notification", () => {
							notified = true;
							wake?.();
						});
						self.on("error", (error) => {
							if (listener === self) dropListener(error);
						});
						self.on("end", () => {
							if (listener === self) dropListener(new Error("listener connection ended"));
						});
						await self.query(`listen ${CHANNEL}`);
						if (running) listener = self;
						else self.release(true);
					} catch (err) {
						retryListenAt = Date.now() + idlePollMs;
						logger.warn({ err }, "could not listen for job notifications; polling");
						client?.release(true);
					} finally {
						connecting = undefined;
					}
				})();
			};
			/** how long an idle worker sleeps: pollMs without a listener, else until a job may be due */
			const idleWait = async (): Promise<number> => {
				if (!listener) return pollMs;
				try {
					const rows = rowsOf(
						await db.query(
							`select ceil(extract(epoch from (min(greatest(run_at, coalesce(locked_until, run_at))) - now())) * 1000) as ms
							 from ${TABLE} where dead_at is null`,
						),
					) as unknown as { ms: string | number | null }[];
					const ms = rows[0]?.ms;
					if (ms === null || ms === undefined) return idlePollMs;
					return Math.min(idlePollMs, Math.max(10, Number(ms)));
				} catch {
					return pollMs;
				}
			};

			// every write after the claim names it: a worker whose claim lapsed and was retaken changes nothing
			const settle = async (job: JobEnvelope, token: string) => {
				const controller = new AbortController();
				runningHere.set(job.id, controller);
				const renew = setInterval(
					() => {
						db.query(
							`update ${TABLE} set locked_until = now() + $3::bigint * interval '1 millisecond' where id = $1 and claim_token = $2`,
							[job.id, token, visibilityMs],
						)
							.then((result) => {
								// cancelled, or the claim lapsed and another worker has it
								if (rowCount(result) === 0)
									controller.abort(new JobCancelledError(`Job ${job.id} is no longer claimed`));
							})
							.catch((err: unknown) =>
								logger.warn({ err, jobId: job.id }, "could not extend a job's claim"),
							);
					},
					Math.max(50, Math.floor(visibilityMs / 3)),
				);
				let outcome: Awaited<ReturnType<typeof handle>>;
				try {
					outcome = await handle(job, { signal: controller.signal });
				} finally {
					clearInterval(renew);
					runningHere.delete(job.id);
				}
				if (outcome.status === "done") {
					const result = await db.query(`delete from ${TABLE} where id = $1 and claim_token = $2`, [
						job.id,
						token,
					]);
					if (job.key && rowCount(result) > 0) await settleKey(job, "done");
				} else if (outcome.status === "retry")
					await db.query(
						`update ${TABLE} set attempt = attempt + 1, run_at = now() + $3::bigint * interval '1 millisecond', locked_until = null, claim_token = null, last_error = $4 where id = $1 and claim_token = $2`,
						[job.id, token, outcome.delayMs, String(outcome.error)],
					);
				else if (outcome.status === "dead") {
					await db.query(
						`update ${TABLE} set dead_at = now(), locked_until = null, claim_token = null, last_error = $3 where id = $1 and claim_token = $2`,
						[job.id, token, String(outcome.error)],
					);
					if (job.key) await settleKey(job, "dead");
				}
			};

			const loop = (async () => {
				while (running) {
					notified = false;
					const free = concurrency - inFlight.size;
					let claimed: Row[] = [];
					if (free > 0) {
						try {
							claimed = rowsOf(
								await db.query(
									`with due as (
										select id from ${TABLE}
										where dead_at is null and run_at <= now() and (locked_until is null or locked_until < now())
										order by run_at limit $1 for update skip locked
									)
									update ${TABLE} j set
										locked_until = now() + $2::bigint * interval '1 millisecond',
										claim_token = gen_random_uuid()::text,
										-- an earlier claim lapsed: its worker died mid-run, which uses up an attempt
										attempt = case when j.claim_token is null then j.attempt else j.attempt + 1 end
									from due where j.id = due.id
									returning j.*`,
									[free, visibilityMs],
								),
							);
						} catch (err) {
							logger.error({ err }, "could not claim jobs");
						}
					}
					for (const row of claimed) {
						const run = settle(toJob(row), row.claim_token)
							.catch((err) =>
								logger.error({ err, jobId: row.id }, "could not record a job's outcome"),
							)
							.finally(() => {
								inFlight.delete(run);
								wake?.();
							});
						inFlight.add(run);
					}
					if (deadRetentionMs !== null && Date.now() >= nextPurge) {
						nextPurge = Date.now() + PURGE_EVERY_MS;
						purge()
							.then((n) => {
								if (n > 0) logger.info({ purged: n }, "deleted old dead jobs");
							})
							.catch((err: unknown) => logger.warn({ err }, "could not purge dead jobs"));
					}
					startListening();
					// a full batch means more may be due: look again at once
					if (claimed.length === 0 || claimed.length < free) {
						const ms = free > 0 ? await idleWait() : pollMs;
						if (!running) break;
						if (notified) continue;
						await new Promise<void>((resolve) => {
							wake = resolve;
							setTimeout(resolve, ms);
						});
					}
				}
			})();

			return async () => {
				running = false;
				wake?.();
				await loop;
				await connecting;
				if (listener) dropListener();
				await Promise.all([...inFlight]);
			};
		},
	};
}
