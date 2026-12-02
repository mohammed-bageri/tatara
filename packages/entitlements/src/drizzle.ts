import { and, eq } from "drizzle-orm";
import type { EntitlementsStore, Grant, OverrideRow } from "./types.ts";

/** The app's entitlement tables (src/core/entitlements/db/entitlements.schema.ts), Postgres or MySQL. */
export interface DrizzleEntitlementsTables {
	// biome-ignore lint/suspicious/noExplicitAny: the same queries run on pg and mysql tables
	entitlementPlanGrants: any;
	// biome-ignore lint/suspicious/noExplicitAny: as above
	entitlementOrgPlans: any;
	// biome-ignore lint/suspicious/noExplicitAny: as above
	entitlementOverrides: any;
}

interface GrantRecord {
	plan: string;
	key: string;
	enabled: boolean;
	limitValue: number | null;
}

type OverrideRecord = Omit<OverrideRow, "limit"> & { limitValue: number | null };

const toGrant = (row: GrantRecord): Grant => ({
	key: row.key,
	enabled: row.enabled,
	limit: row.limitValue,
});

const toOverride = ({ limitValue, ...row }: OverrideRecord): OverrideRow => ({
	...row,
	limit: limitValue,
});

/** The EntitlementsStore for Drizzle, over the app's database and its entitlement tables. */
export function drizzleEntitlementsStore(
	// biome-ignore lint/suspicious/noExplicitAny: a pg or mysql drizzle database
	db: any,
	tables: DrizzleEntitlementsTables,
): EntitlementsStore {
	const { entitlementOrgPlans: orgPlans, entitlementOverrides: overrides } = tables;
	const grants = tables.entitlementPlanGrants;
	const grantWhere = (plan: string, key: string) => and(eq(grants.plan, plan), eq(grants.key, key));
	const overrideWhere = (orgId: string, key: string) =>
		and(eq(overrides.orgId, orgId), eq(overrides.key, key));

	return {
		async planGrants(plan) {
			const rows: GrantRecord[] = await db.select().from(grants).where(eq(grants.plan, plan));
			return rows.map(toGrant);
		},

		async listPlans() {
			const rows: GrantRecord[] = await db.select().from(grants);
			const byPlan = new Map<string, Grant[]>();
			for (const row of rows) byPlan.set(row.plan, [...(byPlan.get(row.plan) ?? []), toGrant(row)]);
			return [...byPlan]
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([plan, list]) => ({ plan, grants: list }));
		},

		async setPlanGrant(plan, grant) {
			// portable upsert: pg and mysql spell ON CONFLICT differently
			// biome-ignore lint/suspicious/noExplicitAny: the app's pg or mysql transaction
			await db.transaction(async (tx: any) => {
				await tx.delete(grants).where(grantWhere(plan, grant.key));
				await tx
					.insert(grants)
					.values({ plan, key: grant.key, enabled: grant.enabled, limitValue: grant.limit });
			});
		},

		async removePlanGrant(plan, key) {
			const existing = await db
				.select({ key: grants.key })
				.from(grants)
				.where(grantWhere(plan, key));
			if (existing.length === 0) return false;
			await db.delete(grants).where(grantWhere(plan, key));
			return true;
		},

		async orgPlan(orgId) {
			const [row] = await db
				.select({ plan: orgPlans.plan })
				.from(orgPlans)
				.where(eq(orgPlans.orgId, orgId));
			return (row as { plan: string } | undefined)?.plan ?? null;
		},

		async setOrgPlan(orgId, plan) {
			// biome-ignore lint/suspicious/noExplicitAny: the app's pg or mysql transaction
			await db.transaction(async (tx: any) => {
				await tx.delete(orgPlans).where(eq(orgPlans.orgId, orgId));
				if (plan !== null) await tx.insert(orgPlans).values({ orgId, plan, updatedAt: new Date() });
			});
		},

		async listOverrides(orgId) {
			const rows: OverrideRecord[] = await db
				.select()
				.from(overrides)
				.where(eq(overrides.orgId, orgId));
			return rows.map(toOverride);
		},

		async setOverride(input) {
			const now = new Date();
			// biome-ignore lint/suspicious/noExplicitAny: the app's pg or mysql transaction
			return db.transaction(async (tx: any) => {
				const [existing] = await tx
					.select({ createdAt: overrides.createdAt })
					.from(overrides)
					.where(overrideWhere(input.orgId, input.key));
				await tx.delete(overrides).where(overrideWhere(input.orgId, input.key));
				const row: OverrideRow = {
					...input,
					createdAt: (existing as { createdAt: Date } | undefined)?.createdAt ?? now,
					updatedAt: now,
				};
				const { limit, ...rest } = row;
				await tx.insert(overrides).values({ ...rest, limitValue: limit });
				return row;
			});
		},

		async removeOverride(orgId, key) {
			const existing = await db
				.select({ key: overrides.key })
				.from(overrides)
				.where(overrideWhere(orgId, key));
			if (existing.length === 0) return false;
			await db.delete(overrides).where(overrideWhere(orgId, key));
			return true;
		},
	};
}
