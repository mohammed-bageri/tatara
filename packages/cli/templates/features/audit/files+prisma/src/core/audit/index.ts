import { type AuditActionsOf, createAudit, mergeAuditActions } from "@tatara/audit";
import { prismaAuditStore } from "@tatara/audit/prisma";
import { db } from "#core/db/client";
import { auditActions } from "#generated/auditActions";
// tatara:slot imports

export type AuditAction = AuditActionsOf<(typeof auditActions)[number]>;

/** The app's audit log: its table (prisma/models/audit.prisma) and every module's audit/index.ts. */
export const auditLog = createAudit<AuditAction>({
	store: prismaAuditStore(db),
	catalog: mergeAuditActions(...auditActions),
	// tatara:slot options
});

/** `audit(tx, entry)` commits with the change it records; `audit(entry)` writes on its own. */
export const { audit } = auditLog;
