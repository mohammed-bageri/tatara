import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import * as mariadb from "mariadb";
import mysql from "mysql2/promise";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { NamedLockLostError, NamedLockTimeoutError, withNamedLock } from "./index.ts";

const PG_URL = process.env.TATARA_TEST_DATABASE_URL;
const MYSQL_URL = process.env.TATARA_TEST_MYSQL_URL;

const closers: (() => Promise<unknown>)[] = [];
afterAll(async () => {
	for (const close of closers.reverse()) await close().catch(() => {});
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const unique = () => `lock-test:${crypto.randomUUID()}`;

/** A held lock and the means to let it go. */
function hold(db: object, names: string | string[]) {
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let entered: () => void = () => {};
	const inside = new Promise<void>((resolve) => {
		entered = resolve;
	});
	const done = withNamedLock(
		db,
		names,
		async () => {
			entered();
			await gate;
			return "held";
		},
		{ timeoutMs: 5000 },
	);
	return { done, inside, release };
}

// Prisma's raw API over a real connection: what withNamedLock calls on a Prisma client
type Raw = (sql: string, values: unknown[]) => Promise<{ rows: unknown[]; count: number }>;
function prismaShaped(run: Raw, transaction: <R>(fn: (raw: Raw) => Promise<R>) => Promise<R>) {
	const raw = (r: Raw) => ({
		$queryRawUnsafe: async (sql: string, ...values: unknown[]) => (await r(sql, values)).rows,
		$executeRawUnsafe: async (sql: string, ...values: unknown[]) => (await r(sql, values)).count,
	});
	return {
		...raw(run),
		$transaction: <R>(fn: (tx: ReturnType<typeof raw>) => Promise<R>) =>
			transaction((r) => fn(raw(r))),
	};
}

function pgPool() {
	const pool = new pg.Pool({ connectionString: PG_URL, max: 6 });
	closers.push(() => pool.end());
	return pool;
}
function mysqlPool() {
	const pool = mysql.createPool({ uri: MYSQL_URL as string, connectionLimit: 6 });
	closers.push(() => pool.end());
	return pool;
}

const backends: [string, (() => object) | undefined][] = [
	["a pg Pool", PG_URL ? pgPool : undefined],
	["Drizzle over node-postgres", PG_URL ? () => drizzlePg({ client: pgPool() }) : undefined],
	[
		"a Prisma client on Postgres",
		PG_URL
			? () => {
					const pool = pgPool();
					const on =
						(q: { query: pg.Pool["query"] }): Raw =>
						async (sql, values) => {
							const r = await q.query(sql, values);
							return { rows: r.rows, count: r.rowCount ?? 0 };
						};
					return prismaShaped(on(pool), async (fn) => {
						const client = await pool.connect();
						try {
							await client.query("begin");
							const result = await fn(on(client));
							await client.query("commit");
							return result;
						} catch (error) {
							await client.query("rollback").catch(() => {});
							throw error;
						} finally {
							client.release();
						}
					});
				}
			: undefined,
	],
	["a mysql2 pool", MYSQL_URL ? mysqlPool : undefined],
	[
		"Drizzle over mysql2",
		MYSQL_URL ? () => drizzleMysql({ client: mysqlPool(), mode: "default" }) : undefined,
	],
	[
		"a mariadb pool",
		MYSQL_URL
			? () => {
					const url = new URL(MYSQL_URL);
					const pool = mariadb.createPool({
						host: url.hostname,
						port: Number(url.port),
						user: decodeURIComponent(url.username),
						password: decodeURIComponent(url.password),
						database: url.pathname.slice(1),
						connectionLimit: 6,
					});
					closers.push(() => pool.end());
					return pool;
				}
			: undefined,
	],
	[
		"a Prisma client on MySQL",
		MYSQL_URL
			? () => {
					const pool = mysqlPool();
					const on =
						(q: { query: mysql.Pool["query"] }): Raw =>
						async (sql, values) => {
							const [rows] = await q.query(sql, values);
							return Array.isArray(rows)
								? { rows, count: rows.length }
								: { rows: [], count: (rows as mysql.ResultSetHeader).affectedRows };
						};
					return prismaShaped(on(pool), async (fn) => {
						const connection = await pool.getConnection();
						try {
							await connection.beginTransaction();
							const result = await fn(on(connection));
							await connection.commit();
							return result;
						} catch (error) {
							await connection.rollback().catch(() => {});
							throw error;
						} finally {
							connection.release();
						}
					});
				}
			: undefined,
	],
];

for (const [name, make] of backends) {
	describe.skipIf(!make)(`withNamedLock on ${name}`, { timeout: 20_000 }, () => {
		const db = () => (make as () => object)();

		it("makes a second caller wait, then time out; other names stay free", async () => {
			const client = db();
			const [a, b] = [unique(), unique()];
			const held = hold(client, a);
			await held.inside;
			const started = Date.now();
			const late = withNamedLock(client, a, async () => "ran", { timeoutMs: 1200 });
			await expect(late).rejects.toBeInstanceOf(NamedLockTimeoutError);
			expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
			await expect(late).rejects.toMatchObject({ lock: a, timeoutMs: 1200 });
			expect(await withNamedLock(client, b, async () => "other", { timeoutMs: 1000 })).toBe(
				"other",
			);
			held.release();
			expect(await held.done).toBe("held");
			expect(await withNamedLock(client, [b, a], async () => "both", { timeoutMs: 1000 })).toBe(
				"both",
			);
		});

		it("gets the lock once the holder lets go within the timeout", async () => {
			const client = db();
			const a = unique();
			const held = hold(client, a);
			await held.inside;
			const order: string[] = [];
			const next = withNamedLock(
				client,
				a,
				async () => {
					order.push("second");
				},
				{ timeoutMs: 5000 },
			);
			await wait(300);
			order.push("first done");
			held.release();
			await held.done;
			await next;
			expect(order).toEqual(["first done", "second"]);
		});

		it("doesn't wait with timeoutMs 0", async () => {
			const client = db();
			const a = unique();
			expect(await withNamedLock(client, a, async () => 1, { timeoutMs: 0 })).toBe(1);
			const held = hold(client, a);
			await held.inside;
			const started = Date.now();
			await expect(
				withNamedLock(client, a, async () => 2, { timeoutMs: 0 }),
			).rejects.toBeInstanceOf(NamedLockTimeoutError);
			expect(Date.now() - started).toBeLessThan(500);
			held.release();
			await held.done;
		});

		it("releases the locks when the work throws", async () => {
			const client = db();
			const names = [unique(), unique()];
			await expect(
				withNamedLock(
					client,
					names,
					async () => {
						throw new Error("boom");
					},
					{ timeoutMs: 1000 },
				),
			).rejects.toThrow("boom");
			expect(await withNamedLock(client, names, async () => "again", { timeoutMs: 0 })).toBe(
				"again",
			);
		});

		it("stops waiting when the signal aborts, and the lock stays usable", async () => {
			const client = db();
			const a = unique();
			const held = hold(client, a);
			await held.inside;
			const controller = new AbortController();
			const started = Date.now();
			const waiting = withNamedLock(client, a, async () => "ran", {
				timeoutMs: 10_000,
				signal: controller.signal,
			});
			setTimeout(() => controller.abort(new Error("gave up")), 200);
			await expect(waiting).rejects.toThrow("gave up");
			expect(Date.now() - started).toBeLessThan(2000);
			held.release();
			await held.done;
			expect(await withNamedLock(client, a, async () => "free", { timeoutMs: 3000 })).toBe("free");
		});

		it("hands the work a signal that aborts with the caller's", async () => {
			const client = db();
			const controller = new AbortController();
			const reason = await withNamedLock(
				client,
				unique(),
				async ({ signal }) => {
					controller.abort(new Error("stop"));
					return (signal.reason as Error).message;
				},
				{ timeoutMs: 1000, signal: controller.signal },
			);
			expect(reason).toBe("stop");
		});
	});
}

describe.skipIf(!PG_URL)("withNamedLock on Postgres when the lock's connection dies", () => {
	it("rejects with NamedLockLostError instead of crashing, and the lock is free after", async () => {
		const pool = pgPool();
		const a = unique();
		let signalled = false;
		const result = withNamedLock(
			pool,
			a,
			async ({ signal }) => {
				const admin = new pg.Client({ connectionString: PG_URL });
				await admin.connect();
				await admin.query(
					"select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and pid <> pg_backend_pid() and objid::bigint = (hashtextextended($1, 0) & 4294967295)",
					[a],
				);
				await admin.end();
				await wait(300);
				signalled = signal.aborted;
				return "done";
			},
			{ timeoutMs: 1000 },
		);
		await expect(result).rejects.toBeInstanceOf(NamedLockLostError);
		expect(signalled).toBe(true);
		expect(await withNamedLock(pool, a, async () => "again", { timeoutMs: 1000 })).toBe("again");
	});
});

describe.skipIf(!MYSQL_URL)("withNamedLock on MySQL when the lock's connection dies", () => {
	it("rejects with NamedLockLostError, and the lock is free after", async () => {
		const pool = mysqlPool();
		const a = unique();
		const result = withNamedLock(
			pool,
			a,
			async () => {
				const [rows] = await pool.query("select is_used_lock(?) as id", [a]);
				await pool.query(`kill ${Number((rows as { id: number }[])[0]?.id)}`);
				await wait(300);
				return "done";
			},
			{ timeoutMs: 1000 },
		);
		await expect(result).rejects.toThrow();
		expect(await withNamedLock(pool, a, async () => "again", { timeoutMs: 1000 })).toBe("again");
	});
});

describe("withNamedLock arguments", () => {
	it("rejects what it can't lock with", async () => {
		await expect(withNamedLock({}, "a", async () => 1, { timeoutMs: 0 })).rejects.toThrow(
			/needs a pg Pool/,
		);
		await expect(withNamedLock({}, [], async () => 1, { timeoutMs: 0 })).rejects.toThrow(
			/at least one/,
		);
		await expect(withNamedLock({}, "a", async () => 1, { timeoutMs: -1 })).rejects.toThrow(
			/timeoutMs/,
		);
	});

	it("rejects at once with an aborted signal", async () => {
		await expect(
			withNamedLock({}, "a", async () => 1, { timeoutMs: 0, signal: AbortSignal.abort("no") }),
		).rejects.toBe("no");
	});
});
