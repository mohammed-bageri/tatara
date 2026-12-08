import { type CommandDefinition, defineCommand } from "@tatara/core";
import { z } from "zod";
import type { Audit } from "./audit.ts";

/** audit:purge; wired into the app by `tatara sync`. */
export function auditCommands({
	auditLog,
}: {
	// biome-ignore lint/suspicious/noExplicitAny: any app's actions
	auditLog: Audit<any>;
}): CommandDefinition[] {
	return [
		defineCommand({
			name: "audit:purge",
			description: "Remove audit entries older than the retention period (or --days)",
			args: z.object({ days: z.coerce.number().int().positive().optional() }),
			async run({ days }, { logger }) {
				const before = days === undefined ? undefined : new Date(Date.now() - days * 86_400_000);
				if (before === undefined && auditLog.retentionDays === null) {
					logger.info("no retention period: nothing removed (pass --days)");
					return;
				}
				const removed = await auditLog.purge(before ? { before } : {});
				logger.info({ removed }, "audit entries removed");
			},
		}),
	] as CommandDefinition[];
}
