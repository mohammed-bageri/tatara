import type { AuditActorKind, AuditSummary } from "@tatara/audit";
import { index, json, mysqlTable, timestamp, unique, varchar } from "drizzle-orm/mysql-core";

const ref = () => varchar({ length: 255 });

/** Who did what in an org. Append-only: only retention (`audit:purge`) removes rows. */
export const auditLog = mysqlTable(
	"audit_log",
	{
		id: varchar({ length: 36 }).primaryKey(),
		orgId: ref().notNull(),
		actorKind: varchar({ length: 16 }).$type<AuditActorKind>().notNull(),
		actorId: ref(),
		action: varchar({ length: 128 }).notNull(),
		targetKind: varchar({ length: 64 }),
		targetId: ref(),
		summary: json().$type<AuditSummary>(),
		meta: json().$type<Record<string, unknown>>().notNull(),
		dedupeKey: ref(),
		// millisecond precision: the cursor carries a JS Date
		at: timestamp({ fsp: 3, mode: "date" }).notNull(),
	},
	(t) => [
		index("audit_log_org_at_idx").on(t.orgId, t.at, t.id),
		index("audit_log_org_actor_idx").on(t.orgId, t.actorId, t.at),
		index("audit_log_org_target_idx").on(t.orgId, t.targetKind, t.targetId, t.at),
		index("audit_log_at_idx").on(t.at),
		unique("audit_log_org_dedupe_key").on(t.orgId, t.dedupeKey),
	],
);
