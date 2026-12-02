import { type CommandDefinition, defineCommand, flag } from "@tatara/core";
import { z } from "zod";
import type { Entitlements } from "./entitlements.ts";

// biome-ignore lint/suspicious/noExplicitAny: any app's keys; commands take them as strings
type AnyEntitlements = Entitlements<any, any>;

/** entitlements:plan and entitlements:override; wired into the app by `tatara sync`. */
export function entitlementsCommands({
	entitlements,
}: {
	entitlements: AnyEntitlements;
}): CommandDefinition[] {
	return [
		defineCommand({
			name: "entitlements:plan",
			description: "Put an org on a plan (--plan none removes it)",
			args: z.object({ org: z.string().min(1), plan: z.string().min(1) }),
			async run({ org, plan }, { logger }) {
				await entitlements.setOrgPlan(org, plan === "none" ? null : plan);
				logger.info({ org, plan }, "org plan set");
			},
		}),
		defineCommand({
			name: "entitlements:override",
			description: "Grant or revoke a feature, or set a limit, for one org (--remove drops it)",
			args: z.object({
				org: z.string().min(1),
				key: z.string().min(1),
				enabled: flag().default(true),
				limit: z
					.string()
					.regex(/^(\d+|unlimited)$/)
					.optional(),
				expires: z.iso.datetime({ offset: true }).optional(),
				note: z.string().optional(),
				remove: flag().default(false),
			}),
			async run({ org, key, enabled, limit, expires, note, remove }, { logger }) {
				if (remove) {
					const removed = await entitlements.removeOverride(org, key);
					logger.info({ org, key, removed }, removed ? "override removed" : "no such override");
					return;
				}
				const row = await entitlements.setOverride(org, {
					key,
					enabled,
					limit: limit === undefined || limit === "unlimited" ? null : Number(limit),
					note: note ?? null,
					expiresAt: expires ? new Date(expires) : null,
				});
				logger.info({ ...row }, "override set");
			},
		}),
	] as CommandDefinition[];
}
