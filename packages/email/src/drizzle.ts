/** The queue and suppression stores for Drizzle, over the app's tables (Postgres or MySQL). */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lt, lte, or, sql } from "drizzle-orm";
import type {
	EmailJob,
	EmailJobFilter,
	EmailJobStatus,
	EmailQueueStore,
	SentMessageRef,
} from "./queue.ts";
import type { SuppressionReason, SuppressionStore } from "./suppression.ts";

/** src/core/email/db/email.schema.ts */
export interface DrizzleEmailTables {
	// biome-ignore lint/suspicious/noExplicitAny: the same queries run on pg and mysql tables
	emailJobs: any;
	// biome-ignore lint/suspicious/noExplicitAny: as above
	emailSendLog: any;
}

export interface DrizzleSuppressionTables {
	// biome-ignore lint/suspicious/noExplicitAny: as above
	emailSuppressions: any;
}

/** Rows a statement changed: node-postgres says rowCount, mysql2 affectedRows. */
const changed = (result: unknown): number => {
	const r = result as { rowCount?: number; affectedRows?: number } & {
		0?: { affectedRows?: number };
	};
	return r.rowCount ?? r.affectedRows ?? r[0]?.affectedRows ?? 0;
};

/** A MySQL duplicate key, however deep Drizzle wrapped it. */
function isDuplicate(error: unknown): boolean {
	for (let e = error as { code?: string; errno?: number; cause?: unknown } | undefined; e; ) {
		if (e.code === "ER_DUP_ENTRY" || e.errno === 1062) return true;
		e = e.cause as typeof e;
	}
	return false;
}

/**
 * Inserts unless the unique key exists; whether it did. Postgres skips the conflict (a failed
 * insert would abort the caller's transaction); MySQL fails only the statement.
 */
// biome-ignore lint/suspicious/noExplicitAny: a pg or mysql drizzle database or transaction
async function insertNew(executor: any, table: any, values: object, target: unknown[]) {
	const insert = executor.insert(table).values(values);
	if (typeof insert.onConflictDoNothing === "function")
		return changed(await insert.onConflictDoNothing({ target })) === 1;
	try {
		await insert;
		return true;
	} catch (error) {
		if (isDuplicate(error)) return false;
		throw error;
	}
}

const parseVariables = (value: unknown): Record<string, unknown> =>
	typeof value === "string" ? JSON.parse(value) : ((value ?? {}) as Record<string, unknown>);

/** The EmailQueueStore for Drizzle. `executor` is the app's `db | transaction`. */
export function drizzleEmailQueueStore(
	// biome-ignore lint/suspicious/noExplicitAny: a pg or mysql drizzle database
	db: any,
	tables: DrizzleEmailTables,
): EmailQueueStore {
	const { emailJobs: j, emailSendLog: l } = tables;
	const on = (executor: unknown) => executor ?? db;
	const toJob = (row: EmailJob): EmailJob => ({ ...row, variables: parseVariables(row.variables) });
	const matching = (filter: EmailJobFilter, from: readonly EmailJobStatus[]) =>
		and(
			inArray(j.status, [...from]),
			"ids" in filter
				? inArray(j.id, [...filter.ids])
				: "idempotencyKey" in filter
					? eq(j.idempotencyKey, filter.idempotencyKey)
					: and(eq(j.entityType, filter.entityType), eq(j.entityId, filter.entityId)),
		);
	const one = async (where: unknown) => {
		const [row] = await db.select().from(j).where(where).limit(1);
		return row ? toJob(row) : null;
	};
	return {
		async insert(job, executor) {
			const id = randomUUID();
			return (await insertNew(on(executor), j, { ...job, id }, [j.idempotencyKey])) ? id : null;
		},
		async claimDue(now, limit, leaseUntil) {
			// biome-ignore lint/suspicious/noExplicitAny: the database's transaction
			return db.transaction(async (tx: any) => {
				const due: { id: string; status: EmailJobStatus }[] = await tx
					.select({ id: j.id, status: j.status })
					.from(j)
					.where(
						or(
							and(eq(j.status, "pending"), lte(j.scheduledFor, now), lte(j.nextAttemptAt, now)),
							// its worker died: the attempt it crashed in counts
							and(eq(j.status, "processing"), lt(j.claimedUntil, now)),
						),
					)
					.orderBy(asc(j.nextAttemptAt))
					.limit(limit)
					.for("update", { skipLocked: true });
				if (due.length === 0) return [];
				const claim = { status: "processing", claimedUntil: leaseUntil, updatedAt: now };
				const expired = due.filter((d) => d.status === "processing").map((d) => d.id);
				const pending = due.filter((d) => d.status !== "processing").map((d) => d.id);
				if (pending.length) await tx.update(j).set(claim).where(inArray(j.id, pending));
				if (expired.length)
					await tx
						.update(j)
						.set({ ...claim, attempts: sql`${j.attempts} + 1` })
						.where(inArray(j.id, expired));
				const rows = await tx
					.select()
					.from(j)
					.where(
						inArray(
							j.id,
							due.map((d) => d.id),
						),
					)
					.orderBy(asc(j.nextAttemptAt));
				return rows.map(toJob);
			});
		},
		async update(id, patch, lease) {
			const where = lease
				? and(eq(j.id, id), eq(j.status, "processing"), eq(j.claimedUntil, lease))
				: eq(j.id, id);
			return changed(await db.update(j).set(patch).where(where)) === 1;
		},
		async updateWhere(filter, from, patch, executor) {
			return changed(await on(executor).update(j).set(patch).where(matching(filter, from)));
		},
		async deleteWhere(filter, from, executor) {
			return changed(await on(executor).delete(j).where(matching(filter, from)));
		},
		get: (id) => one(eq(j.id, id)),
		findByIdempotencyKey: (key) => one(eq(j.idempotencyKey, key)),
		async log(entry) {
			await db.insert(l).values({ ...entry, id: randomUUID() });
		},
		async findSent(providerMessageId) {
			const [row] = await db
				.select({ orgId: l.orgId, jobId: l.jobId, recipient: l.recipient })
				.from(l)
				.where(and(eq(l.providerMessageId, providerMessageId), eq(l.status, "sent")))
				.limit(1);
			return (row as SentMessageRef | undefined) ?? null;
		},
	};
}

/** The SuppressionStore for Drizzle. */
export function drizzleSuppressionStore(
	// biome-ignore lint/suspicious/noExplicitAny: a pg or mysql drizzle database
	db: any,
	tables: DrizzleSuppressionTables,
): SuppressionStore {
	const { emailSuppressions: s } = tables;
	return {
		async find(orgId, hashes) {
			if (hashes.length === 0) return new Map();
			const rows: { hash: string; reason: SuppressionReason }[] = await db
				.select({ hash: s.hash, reason: s.reason })
				.from(s)
				.where(and(eq(s.orgId, orgId), inArray(s.hash, [...hashes])));
			return new Map(rows.map((r) => [r.hash, r.reason]));
		},
		async add(entry) {
			const at = new Date();
			if (await insertNew(db, s, { ...entry, createdAt: at, updatedAt: at }, [s.orgId, s.hash]))
				return;
			if (entry.reason === "unsubscribed") return;
			// a bounce or complaint replaces an unsubscribe, in one conditional update
			await db
				.update(s)
				.set({ reason: entry.reason, sourceJobId: entry.sourceJobId, updatedAt: at })
				.where(and(eq(s.orgId, entry.orgId), eq(s.hash, entry.hash), eq(s.reason, "unsubscribed")));
		},
	};
}
