/** An in-memory EntitlementsStore with the same semantics as the ORM stores, for unit tests. */
import type { EntitlementsStore, Grant, OverrideRow } from "./types.ts";

export function memoryEntitlementsStore(): EntitlementsStore {
	const plans = new Map<string, Map<string, Grant>>();
	const orgPlans = new Map<string, string>();
	const overrides = new Map<string, Map<string, OverrideRow>>();
	const copy = <T extends object>(row: T): T => ({ ...row });

	return {
		async planGrants(plan) {
			return [...(plans.get(plan)?.values() ?? [])].map(copy);
		},
		async listPlans() {
			return [...plans]
				.filter(([, grants]) => grants.size > 0)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([plan, grants]) => ({ plan, grants: [...grants.values()].map(copy) }));
		},
		async setPlanGrant(plan, grant) {
			const grants = plans.get(plan) ?? new Map<string, Grant>();
			grants.set(grant.key, copy(grant));
			plans.set(plan, grants);
		},
		async removePlanGrant(plan, key) {
			return plans.get(plan)?.delete(key) ?? false;
		},
		async orgPlan(orgId) {
			return orgPlans.get(orgId) ?? null;
		},
		async setOrgPlan(orgId, plan) {
			if (plan === null) orgPlans.delete(orgId);
			else orgPlans.set(orgId, plan);
		},
		async listOverrides(orgId) {
			return [...(overrides.get(orgId)?.values() ?? [])].map(copy);
		},
		async setOverride(input) {
			const rows = overrides.get(input.orgId) ?? new Map<string, OverrideRow>();
			const now = new Date();
			const row: OverrideRow = {
				...input,
				createdAt: rows.get(input.key)?.createdAt ?? now,
				updatedAt: now,
			};
			rows.set(input.key, row);
			overrides.set(input.orgId, rows);
			return copy(row);
		},
		async removeOverride(orgId, key) {
			return overrides.get(orgId)?.delete(key) ?? false;
		},
	};
}
