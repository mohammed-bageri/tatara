import { type AuditActionsOf, createAudit, mergeAuditActions } from "@tatara/audit";
import { drizzleAuditStore } from "@tatara/audit/drizzle";
import * as tables from "#core/audit/db/audit.schema";
import { db } from "#core/db/client";
import { auditActions } from "#generated/auditActions";
// tatara:slot imports

export type AuditAction = AuditActionsOf<(typeof auditActions)[number]>;

/** The app's audit log: its table (audit.schema.ts) and every module's audit/index.ts. */
export const auditLog = createAudit<AuditAction>({
	store: drizzleAuditStore(db, tables),
	catalog: mergeAuditActions(...auditActions),
	// tatara:slot options
});

/** `audit(tx, entry)` commits with the change it records; `audit(entry)` writes on its own. */
export const { audit } = auditLog;
