/**
 * Named locks across processes: Postgres advisory locks or MySQL `GET_LOCK`, held on a connection
 * of their own so the work inside can use `db` and open transactions freely.
 */
import { createHash } from "node:crypto";

export interface NamedLockOptions {
	/** how long to wait for the locks, all together; 0 takes them only if they are free now */
	timeoutMs: number;
	/** stops waiting (rejects with its reason); also passed to `fn` */
	signal?: AbortSignal;
	/** for a Prisma client: skips the `select version()` that tells Postgres from MySQL */
	dialect?: "postgres" | "mysql";
}

export interface NamedLockContext {
	/** aborts when the lock's connection is lost (another process may then take the lock) or `options.signal` aborts */
	signal: AbortSignal;
}

/** Another holder kept a lock past `timeoutMs`. */
export class NamedLockTimeoutError extends Error {
	override name = "NamedLockTimeoutError";
	readonly lock: string;
	readonly timeoutMs: number;
	constructor(lock: string, timeoutMs: number) {
		super(`Lock "${lock}" still held by another process after ${timeoutMs}ms`);
		this.lock = lock;
		this.timeoutMs = timeoutMs;
	}
}

/** The lock's connection died while `fn` ran, so the work wasn't exclusive throughout. */
export class NamedLockLostError extends Error {
	override name = "NamedLockLostError";
}

type PgClient = {
	query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
	release(destroy?: boolean | Error): void;
	on?(event: "error", listener: (error: unknown) => void): unknown;
	off?(event: "error", listener: (error: unknown) => void): unknown;
};
type PgPool = { connect(): Promise<PgClient>; totalCount: number };
type MysqlConnection = {
	query(sql: string, params?: unknown[]): Promise<unknown>;
	release(): unknown;
	destroy(): unknown;
	on?(event: "error", listener: (error: unknown) => void): unknown;
	off?(event: "error", listener: (error: unknown) => void): unknown;
};
type MysqlPool = { getConnection(): Promise<MysqlConnection> };
type PrismaRaw = {
	$queryRawUnsafe(sql: string, ...values: unknown[]): Promise<unknown>;
	$executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number>;
};
type PrismaLike = PrismaRaw & {
	$transaction<R>(
		fn: (tx: PrismaRaw) => Promise<R>,
		options?: { maxWait?: number; timeout?: number },
	): Promise<R>;
};

/**
 * A node-postgres pool, a mysql2 or mariadb pool, a Drizzle client over one of them, or a Prisma
 * client (Postgres or MySQL). Not a transaction: the lock needs a connection of its own.
 */
export type NamedLockDatabase = object;

const LOCK_NOT_AVAILABLE = "55P03";
// setTimeout's ceiling; Prisma's interactive transaction timeout is a timer
const FOREVER_MS = 2_147_483_647;
const prismaDialects = new WeakMap<object, Promise<"postgres" | "mysql">>();

/**
 * Runs `fn` holding every named lock, waiting up to `timeoutMs` for them; another process asking
 * for any of them meanwhile waits too. Names are taken in sorted order, so callers asking for
 * overlapping sets can't deadlock. Rejects with NamedLockTimeoutError when the wait runs out.
 */
export async function withNamedLock<T>(
	db: NamedLockDatabase,
	names: string | readonly string[],
	fn: (ctx: NamedLockContext) => Promise<T>,
	options: NamedLockOptions,
): Promise<T> {
	const ordered = [...new Set(typeof names === "string" ? [names] : names)].sort();
	if (ordered.length === 0 || ordered.some((n) => n.length === 0))
		throw new TypeError("withNamedLock needs at least one non-empty lock name");
	if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0)
		throw new TypeError("timeoutMs must be a number of milliseconds >= 0");
	options.signal?.throwIfAborted();
	const lock = { names: ordered, deadline: Date.now() + options.timeoutMs, options };
	const target = unwrap(db);
	if (isPrisma(target)) {
		const dialect = options.dialect ?? (await prismaDialect(target));
		return dialect === "postgres"
			? prismaPostgres(target, lock, fn)
			: prismaMysql(target, lock, fn);
	}
	if (isPgPool(target)) return pgPool(target, lock, fn);
	if (isMysqlPool(target)) return mysqlPool(target, lock, fn);
	throw new TypeError(
		"withNamedLock needs a pg Pool, a mysql2/mariadb pool, a Drizzle client over one, or a Prisma client (not a transaction or a single connection)",
	);
}

interface Lock {
	names: string[];
	deadline: number;
	options: NamedLockOptions;
}

const remaining = (lock: Lock) => Math.max(0, lock.deadline - Date.now());

function unwrap(db: object): object {
	let target: object = db;
	const client = (db as { $client?: unknown }).$client;
	if (client && typeof client === "object") {
		// drizzle-orm/mysql2 built with drizzle({ client }) keeps that whole config as $client
		const inner = (client as { client?: unknown }).client;
		target = inner && typeof inner === "object" && !isMysqlPool(client) ? inner : client;
	}
	// mysql2's callback pool: its promise wrapper has getConnection(): Promise
	const promise = (target as { promise?: unknown }).promise;
	if (typeof promise === "function" && !isMysqlPromisePool(target))
		return (promise as () => object).call(target);
	return target;
}

const isPrisma = (db: object): db is PrismaLike =>
	typeof (db as PrismaLike).$transaction === "function" &&
	typeof (db as PrismaLike).$executeRawUnsafe === "function";
const isPgPool = (db: object): db is PgPool =>
	typeof (db as PgPool).connect === "function" && typeof (db as PgPool).totalCount === "number";
const isMysqlPool = (db: object): db is MysqlPool =>
	typeof (db as MysqlPool).getConnection === "function";
// mysql2's PromisePool keeps the callback pool as `.pool`
const isMysqlPromisePool = (db: object) =>
	isMysqlPool(db) && typeof (db as { pool?: unknown }).pool === "object";

function prismaDialect(db: PrismaLike): Promise<"postgres" | "mysql"> {
	let dialect = prismaDialects.get(db);
	if (!dialect) {
		dialect = db
			.$queryRawUnsafe("select version() as v")
			.then((rows) =>
				/postgres/i.test(String((rows as { v?: unknown }[])[0]?.v)) ? "postgres" : "mysql",
			);
		dialect.catch(() => prismaDialects.delete(db));
		prismaDialects.set(db, dialect);
	}
	return dialect;
}

function isLockTimeout(error: unknown): boolean {
	let current = error;
	for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
		const e = current as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
		if (e.code === LOCK_NOT_AVAILABLE || e.meta?.code === LOCK_NOT_AVAILABLE) return true;
		if (typeof e.message === "string" && /lock timeout/i.test(e.message)) return true;
		current = (current as { cause?: unknown }).cause;
	}
	return false;
}

/**
 * `wait` until it settles or `signal` aborts; `onAbort` cleans up whatever `wait` was doing and
 * says whether to stop waiting (false: it already holds the lock, so the work finishes).
 */
async function abortable<R>(
	wait: Promise<R>,
	signal: AbortSignal | undefined,
	onAbort: () => boolean,
): Promise<R> {
	if (!signal) return wait;
	signal.throwIfAborted();
	let listener: (() => void) | undefined;
	const aborted = new Promise<never>((_, reject) => {
		listener = () => {
			if (onAbort()) reject(signal.reason);
		};
		signal.addEventListener("abort", listener, { once: true });
	});
	wait.catch(() => {});
	try {
		return await Promise.race([wait, aborted]);
	} finally {
		if (listener) signal.removeEventListener("abort", listener);
	}
}

/** The signal `fn` gets: aborts on `outer` or when `lost` fires. */
function workSignal(outer: AbortSignal | undefined) {
	const controller = new AbortController();
	const forward = () => controller.abort(outer?.reason);
	outer?.addEventListener("abort", forward, { once: true });
	return {
		signal: controller.signal,
		lose: (cause: unknown) =>
			controller.abort(new NamedLockLostError("The named lock's connection was lost", { cause })),
		done: () => outer?.removeEventListener("abort", forward),
	};
}

const PG_KEY = "hashtextextended($1, 0)";

async function pgPool<T>(
	pool: PgPool,
	lock: Lock,
	fn: (ctx: NamedLockContext) => Promise<T>,
): Promise<T> {
	const client = await pool.connect();
	const work = workSignal(lock.options.signal);
	let broken = false;
	const onError = (error: unknown) => {
		broken = true;
		work.lose(error);
	};
	client.on?.("error", onError);
	const held: string[] = [];
	try {
		for (const name of lock.names) {
			const wait = remaining(lock);
			if (wait === 0) {
				const { rows } = await client.query(`select pg_try_advisory_lock(${PG_KEY}) as ok`, [name]);
				if (rows[0]?.ok !== true) throw new NamedLockTimeoutError(name, lock.options.timeoutMs);
			} else {
				await client.query("select set_config('lock_timeout', $1, false)", [`${wait}ms`]);
				try {
					await abortable(
						client.query(`select pg_advisory_lock(${PG_KEY})`, [name]),
						lock.options.signal,
						// the session ends with the connection, and any lock it got with it
						() => {
							broken = true;
							return true;
						},
					);
				} catch (error) {
					if (isLockTimeout(error)) throw new NamedLockTimeoutError(name, lock.options.timeoutMs);
					throw error;
				}
			}
			held.push(name);
		}
		const result = await fn({ signal: work.signal });
		if (broken) throw work.signal.reason;
		return result;
	} finally {
		work.done();
		try {
			if (!broken) {
				for (const name of held.reverse())
					await client.query(`select pg_advisory_unlock(${PG_KEY})`, [name]);
				await client.query("reset lock_timeout");
			}
		} catch {
			broken = true;
		} finally {
			client.off?.("error", onError);
			client.release(broken);
		}
	}
}

// GET_LOCK names are at most 64 characters
const mysqlName = (name: string) =>
	name.length <= 64 ? name : `sha1:${createHash("sha1").update(name).digest("hex")}`;
const firstRow = (result: unknown) => {
	// mysql2 resolves [rows, fields]; mariadb resolves the rows
	const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
	return (rows as Record<string, unknown>[])[0];
};
// GET_LOCK waits in whole seconds: round up, so it never gives up sooner than asked
const mysqlSeconds = (lock: Lock) => Math.ceil(remaining(lock) / 1000);
// GET_LOCK: 1 got it, 0 timed out, NULL failed (e.g. killed)
const gotLock = (ok: unknown, name: string, lock: Lock) => {
	if (ok === null || ok === undefined) throw new Error(`GET_LOCK failed for "${name}"`);
	if (Number(ok) !== 1) throw new NamedLockTimeoutError(name, lock.options.timeoutMs);
};

async function mysqlPool<T>(
	pool: MysqlPool,
	lock: Lock,
	fn: (ctx: NamedLockContext) => Promise<T>,
): Promise<T> {
	const connection = await pool.getConnection();
	const work = workSignal(lock.options.signal);
	let broken = false;
	const onError = (error: unknown) => {
		broken = true;
		work.lose(error);
	};
	connection.on?.("error", onError);
	const held: string[] = [];
	try {
		for (const name of lock.names) {
			const result = await abortable(
				connection.query("select get_lock(?, ?) as ok", [mysqlName(name), mysqlSeconds(lock)]),
				lock.options.signal,
				() => {
					broken = true;
					connection.destroy();
					return true;
				},
			);
			gotLock(firstRow(result)?.ok, name, lock);
			held.push(name);
		}
		const result = await fn({ signal: work.signal });
		if (broken) throw work.signal.reason;
		return result;
	} finally {
		work.done();
		try {
			if (!broken)
				for (const name of held.reverse())
					await connection.query("select release_lock(?)", [mysqlName(name)]);
		} catch {
			broken = true;
		} finally {
			connection.off?.("error", onError);
			if (broken) connection.destroy();
			else connection.release();
		}
	}
}

// Prisma has no public way to hold a pooled connection, so the lock lives in an interactive
// transaction kept open around `fn`; `fn` should use the client, not that transaction.
const prismaTx = { timeout: FOREVER_MS };

async function prismaPostgres<T>(
	db: PrismaLike,
	lock: Lock,
	fn: (ctx: NamedLockContext) => Promise<T>,
): Promise<T> {
	const work = workSignal(lock.options.signal);
	let acquired = false;
	const holding = db.$transaction(
		async (tx) => {
			for (const name of lock.names) {
				const wait = remaining(lock);
				if (wait === 0) {
					const rows = (await tx.$queryRawUnsafe(
						`select pg_try_advisory_xact_lock(${PG_KEY}) as ok`,
						name,
					)) as { ok?: unknown }[];
					if (rows[0]?.ok !== true) throw new NamedLockTimeoutError(name, lock.options.timeoutMs);
				} else {
					await tx.$executeRawUnsafe(`set local lock_timeout = '${wait}ms'`);
					try {
						// executeRaw: queryRaw can't read the void pg_advisory_xact_lock returns
						await tx.$executeRawUnsafe(`select pg_advisory_xact_lock(${PG_KEY})`, name);
					} catch (error) {
						if (isLockTimeout(error)) throw new NamedLockTimeoutError(name, lock.options.timeoutMs);
						throw error;
					}
				}
				// aborted while it waited: roll back instead of running the work
				lock.options.signal?.throwIfAborted();
			}
			acquired = true;
			return fn({ signal: work.signal });
		},
		{ ...prismaTx, maxWait: Math.max(2000, lock.options.timeoutMs) },
	);
	try {
		return await abortable(holding, lock.options.signal, () => !acquired);
	} finally {
		work.done();
	}
}

async function prismaMysql<T>(
	db: PrismaLike,
	lock: Lock,
	fn: (ctx: NamedLockContext) => Promise<T>,
): Promise<T> {
	const work = workSignal(lock.options.signal);
	let acquired = false;
	const holding = db.$transaction(
		async (tx) => {
			const held: string[] = [];
			try {
				for (const name of lock.names) {
					const rows = (await tx.$queryRawUnsafe(
						"select get_lock(?, ?) as ok",
						mysqlName(name),
						mysqlSeconds(lock),
					)) as { ok?: unknown }[];
					gotLock(rows[0]?.ok, name, lock);
					held.push(name);
					lock.options.signal?.throwIfAborted();
				}
				acquired = true;
				return await fn({ signal: work.signal });
			} finally {
				// GET_LOCK belongs to the session, not the transaction: release before the connection goes back
				for (const name of held.reverse())
					await tx.$queryRawUnsafe("select release_lock(?) as ok", mysqlName(name));
			}
		},
		{ ...prismaTx, maxWait: Math.max(2000, lock.options.timeoutMs) },
	);
	try {
		return await abortable(holding, lock.options.signal, () => !acquired);
	} finally {
		work.done();
	}
}
