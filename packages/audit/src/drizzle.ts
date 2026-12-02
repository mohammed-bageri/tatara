import { and, desc, eq, gte, inArray, like, lt, or, type SQL } from "drizzle-orm";
import { prefixPattern, splitActions } from "./filter.ts";
import type { AuditCursor, AuditFilter, AuditRecord, AuditStore } from "./types.ts";

/** The app's audit table (src/core/audit/db/audit.schema.ts), Postgres or MySQL. */
export interface DrizzleAuditTables {
	// biome-ignore lint/suspicious/noExplicitAny: the same queries run on pg and mysql tables
	auditLog: any;
}

/** The AuditStore for Drizzle; `insert` writes through the caller's transaction when given one. */
export function drizzleAuditStore(
	// biome-ignore lint/suspicious/noExplicitAny: a pg or mysql drizzle database
	db: any,
	tables: DrizzleAuditTables,
): AuditStore {
	const t = tables.auditLog;

	function where(orgId: string, filter: AuditFilter, after?: AuditCursor): SQL | undefined {
		const { exact, prefixes } = splitActions(filter);
		const actions =
			exact.length + prefixes.length > 0
				? or(
						exact.length ? inArray(t.action, exact) : undefined,
						...prefixes.map((p) => like(t.action, prefixPattern(p))),
					)
				: undefined;
		return and(
			eq(t.orgId, orgId),
			filter.actorId !== undefined ? eq(t.actorId, filter.actorId) : undefined,
			filter.actorKind !== undefined ? eq(t.actorKind, filter.actorKind) : undefined,
			filter.targetKind !== undefined ? eq(t.targetKind, filter.targetKind) : undefined,
			filter.targetId !== undefined ? eq(t.targetId, filter.targetId) : undefined,
			filter.from ? gte(t.at, filter.from) : undefined,
			filter.to ? lt(t.at, filter.to) : undefined,
			actions,
			after ? or(lt(t.at, after.at), and(eq(t.at, after.at), lt(t.id, after.id))) : undefined,
		);
	}

	return {
		async insert(record, executor) {
			const query = (executor ?? db).insert(t);
			if (record.dedupeKey === null) {
				await query.values(record);
				return;
			}
			// pg's builder has onConflictDoNothing, mysql's has ignore (before values)
			if (typeof query.ignore === "function") await query.ignore().values(record);
			else await query.values(record).onConflictDoNothing();
		},

		async list(orgId, filter, limit, after) {
			const rows: AuditRecord[] = await db
				.select()
				.from(t)
				.where(where(orgId, filter, after))
				.orderBy(desc(t.at), desc(t.id))
				.limit(limit);
			return rows.map((row) => ({ ...row, meta: row.meta ?? {} }));
		},

		async purge(before, limit) {
			// two steps: MySQL refuses LIMIT inside an IN subquery
			const rows: { id: string }[] = await db
				.select({ id: t.id })
				.from(t)
				.where(lt(t.at, before))
				.limit(limit);
			if (rows.length === 0) return 0;
			await db.delete(t).where(
				inArray(
					t.id,
					rows.map((r) => r.id),
				),
			);
			return rows.length;
		},
	};
}
