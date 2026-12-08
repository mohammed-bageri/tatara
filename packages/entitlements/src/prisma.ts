import type { EntitlementsStore, Grant, OverrideRow } from "./types.ts";

interface GrantRecord {
	plan: string;
	key: string;
	enabled: boolean;
	limitValue: number | null;
}

type OverrideRecord = Omit<OverrideRow, "limit"> & { limitValue: number | null };

interface Model<Row> {
	findMany(args: object): Promise<Row[]>;
	findFirst(args: object): Promise<Row | null>;
	upsert(args: object): Promise<Row>;
	deleteMany(args: object): Promise<{ count: number }>;
}

/** What the store needs from the app's PrismaClient: the models in prisma/models/entitlements.prisma. */
interface PrismaEntitlementsClient {
	entitlementPlanGrant: Model<GrantRecord>;
	entitlementOrgPlan: Model<{ orgId: string; plan: string }>;
	entitlementOverride: Model<OverrideRecord>;
}

const toGrant = (row: GrantRecord): Grant => ({
	key: row.key,
	enabled: row.enabled,
	limit: row.limitValue,
});

const toOverride = (row: OverrideRecord): OverrideRow => ({
	orgId: row.orgId,
	key: row.key,
	enabled: row.enabled,
	limit: row.limitValue,
	note: row.note,
	expiresAt: row.expiresAt,
	createdAt: row.createdAt,
	updatedAt: row.updatedAt,
});

/** The EntitlementsStore for Prisma, over the app's PrismaClient. */
export function prismaEntitlementsStore(
	client: {
		[K in keyof PrismaEntitlementsClient]: unknown;
	},
): EntitlementsStore {
	const db = client as unknown as PrismaEntitlementsClient;

	return {
		async planGrants(plan) {
			return (await db.entitlementPlanGrant.findMany({ where: { plan } })).map(toGrant);
		},

		async listPlans() {
			const rows = await db.entitlementPlanGrant.findMany({
				orderBy: [{ plan: "asc" }, { key: "asc" }],
			});
			const byPlan = new Map<string, Grant[]>();
			for (const row of rows) byPlan.set(row.plan, [...(byPlan.get(row.plan) ?? []), toGrant(row)]);
			return [...byPlan].map(([plan, grants]) => ({ plan, grants }));
		},

		async setPlanGrant(plan, grant) {
			const data = { enabled: grant.enabled, limitValue: grant.limit };
			await db.entitlementPlanGrant.upsert({
				where: { plan_key: { plan, key: grant.key } },
				create: { plan, key: grant.key, ...data },
				update: data,
			});
		},

		async removePlanGrant(plan, key) {
			return (await db.entitlementPlanGrant.deleteMany({ where: { plan, key } })).count > 0;
		},

		async orgPlan(orgId) {
			return (await db.entitlementOrgPlan.findFirst({ where: { orgId } }))?.plan ?? null;
		},

		async setOrgPlan(orgId, plan) {
			if (plan === null) {
				await db.entitlementOrgPlan.deleteMany({ where: { orgId } });
				return;
			}
			await db.entitlementOrgPlan.upsert({
				where: { orgId },
				create: { orgId, plan },
				update: { plan },
			});
		},

		async listOverrides(orgId) {
			return (await db.entitlementOverride.findMany({ where: { orgId } })).map(toOverride);
		},

		async setOverride(input) {
			const data = {
				enabled: input.enabled,
				limitValue: input.limit,
				note: input.note,
				expiresAt: input.expiresAt,
			};
			const row = await db.entitlementOverride.upsert({
				where: { orgId_key: { orgId: input.orgId, key: input.key } },
				create: { orgId: input.orgId, key: input.key, ...data },
				update: data,
			});
			return toOverride(row);
		},

		async removeOverride(orgId, key) {
			return (await db.entitlementOverride.deleteMany({ where: { orgId, key } })).count > 0;
		},
	};
}
