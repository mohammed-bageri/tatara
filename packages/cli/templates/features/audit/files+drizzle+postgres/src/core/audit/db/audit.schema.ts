import type { AuditActorKind, AuditSummary } from "@tatara/audit";
import { index, jsonb, pgTable, text, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";

/** Who did what in an org. Append-only: only retention (`audit:purge`) removes rows. */
export const auditLog = pgTable(
	"audit_log",
	{
		id: uuid().primaryKey(),
		orgId: text().notNull(),
		actorKind: varchar({ length: 16 }).$type<AuditActorKind>().notNull(),
		actorId: text(),
		action: varchar({ length: 128 }).notNull(),
		targetKind: varchar({ length: 64 }),
		targetId: text(),
		summary: jsonb().$type<AuditSummary>(),
		meta: jsonb().$type<Record<string, unknown>>().notNull().default({}),
		dedupeKey: varchar({ length: 255 }),
		// millisecond precision: the cursor carries a JS Date
		at: timestamp({ withTimezone: true, mode: "date", precision: 3 }).notNull(),
	},
	(t) => [
		index().on(t.orgId, t.at, t.id),
		index().on(t.orgId, t.actorId, t.at),
		index().on(t.orgId, t.targetKind, t.targetId, t.at),
		index().on(t.at),
		unique().on(t.orgId, t.dedupeKey),
	],
);
