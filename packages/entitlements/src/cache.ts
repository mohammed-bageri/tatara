import type { Cache } from "@tatara/cache";
import type { EffectiveEntitlements } from "./types.ts";

export interface EntitlementCache {
	get(orgId: string): Promise<EffectiveEntitlements | undefined>;
	set(orgId: string, value: EffectiveEntitlements): Promise<void>;
	/** the org's plan or overrides changed */
	invalidateOrg(orgId: string): Promise<void>;
	/** a plan's grants changed: every org on it may be stale */
	invalidateAll(): Promise<void>;
}

export type EntitlementInvalidation = { kind: "org"; orgId: string } | { kind: "all" };

export interface EntitlementCacheOptions {
	sharedCache?: Cache;
	localTtlMs?: number;
	/** after every invalidation, e.g. to tell clients to refetch */
	onInvalidate?: (event: EntitlementInvalidation) => void | Promise<void>;
	/** a shared-cache failure; resolution reads the store instead of failing */
	onError?: (error: unknown) => void;
}

const fresh = (value: EffectiveEntitlements) =>
	value.validUntil === null || value.validUntil > Date.now();

/**
 * Resolved-entitlements cache. With `sharedCache`, keys carry a global and a per-org counter that
 * invalidation bumps, so every process sees it at once; a short local layer absorbs hot paths.
 * Without it, an in-process map: invalidation reaches only this process.
 */
export function createEntitlementCache(
	ttlMs: number,
	options: EntitlementCacheOptions = {},
): EntitlementCache {
	const { sharedCache, localTtlMs = 1000, onInvalidate, onError } = options;
	const notify = async (event: EntitlementInvalidation) => {
		await onInvalidate?.(event);
	};

	if (!sharedCache) {
		const entries = new Map<string, { value: EffectiveEntitlements; expires: number }>();
		return {
			async get(orgId) {
				const entry = entries.get(orgId);
				if (!entry || entry.expires < Date.now() || !fresh(entry.value)) return undefined;
				return entry.value;
			},
			async set(orgId, value) {
				if (entries.size > 10_000) entries.clear();
				entries.set(orgId, { value, expires: Date.now() + ttlMs });
			},
			async invalidateOrg(orgId) {
				entries.delete(orgId);
				await notify({ kind: "org", orgId });
			},
			async invalidateAll() {
				entries.clear();
				await notify({ kind: "all" });
			},
		};
	}

	const local = new Map<
		string,
		{ value: EffectiveEntitlements; version: string; expires: number }
	>();
	const GLOBAL = "entitlements:v";
	const orgVersionKey = (orgId: string) => `entitlements:v:o:${orgId}`;
	const valueKey = (orgId: string, version: string) => `entitlements:e:${orgId}:${version}`;

	async function version(orgId: string): Promise<string> {
		const parts = await Promise.all(
			[GLOBAL, orgVersionKey(orgId)].map(async (key) => (await sharedCache?.get<number>(key)) ?? 0),
		);
		return parts.join(".");
	}

	async function bump(key: string): Promise<void> {
		try {
			await sharedCache?.increment(key);
		} catch (error) {
			// the change is written already: other processes may be stale for up to ttlMs
			onError?.(error);
		}
	}

	return {
		async get(orgId) {
			try {
				const current = await version(orgId);
				const hit = local.get(orgId);
				if (hit && hit.expires >= Date.now() && hit.version === current && fresh(hit.value))
					return hit.value;
				const value = await sharedCache.get<EffectiveEntitlements>(valueKey(orgId, current));
				if (!value || !fresh(value)) return undefined;
				local.set(orgId, { value, version: current, expires: Date.now() + localTtlMs });
				return value;
			} catch (error) {
				onError?.(error);
				return undefined;
			}
		},
		async set(orgId, value) {
			try {
				const current = await version(orgId);
				await sharedCache.set(valueKey(orgId, current), value, { ttlMs });
				if (local.size > 10_000) local.clear();
				local.set(orgId, { value, version: current, expires: Date.now() + localTtlMs });
			} catch (error) {
				onError?.(error);
			}
		},
		async invalidateOrg(orgId) {
			await bump(orgVersionKey(orgId));
			local.delete(orgId);
			await notify({ kind: "org", orgId });
		},
		async invalidateAll() {
			await bump(GLOBAL);
			local.clear();
			await notify({ kind: "all" });
		},
	};
}
