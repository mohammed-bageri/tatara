import type { EntitlementCatalog } from "./catalog.ts";
import type { EffectiveEntitlements, Grant, OverrideRow } from "./types.ts";

export const isLive = (override: Pick<OverrideRow, "expiresAt">, now: Date): boolean =>
	!override.expiresAt || override.expiresAt > now;

/**
 * Plan grants, then live overrides (an override wins), classified against the catalog. Keys no
 * longer in the catalog are ignored; a disabled limit is 0.
 */
export function resolveEntitlements(
	catalog: EntitlementCatalog,
	input: { orgId: string; plan: string | null; planGrants: Grant[]; overrides: OverrideRow[] },
	now: Date,
): EffectiveEntitlements {
	const merged = new Map<string, Grant>();
	for (const grant of input.planGrants) merged.set(grant.key, grant);
	let validUntil: number | null = null;
	for (const override of input.overrides) {
		if (!isLive(override, now)) continue;
		merged.set(override.key, override);
		const ends = override.expiresAt?.getTime();
		if (ends !== undefined && (validUntil === null || ends < validUntil)) validUntil = ends;
	}
	const features = Object.entries(catalog.features)
		.filter(([key, spec]) => merged.get(key)?.enabled ?? spec.default ?? false)
		.map(([key]) => key);
	const limits: Record<string, number | null> = {};
	for (const [key, spec] of Object.entries(catalog.limits)) {
		const grant = merged.get(key);
		const fallback = spec.default === undefined ? 0 : spec.default;
		limits[key] = grant ? (grant.enabled ? grant.limit : 0) : fallback;
	}
	return { orgId: input.orgId, plan: input.plan, features, limits, validUntil };
}

/** Whether `used + by` stays within `limit` (null: unlimited). */
export function withinLimit(limit: number | null, used: number, by = 1): boolean {
	return limit === null || used + by <= limit;
}
