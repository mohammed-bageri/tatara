import type { EffectivePermissions } from "./types.ts";

export interface PermissionCache {
	get(
		orgId: string,
		userId: string,
		roles: string[],
	): Promise<{ value?: EffectivePermissions; version?: string }>;
	set(
		orgId: string,
		userId: string,
		roles: string[],
		value: EffectivePermissions,
		version?: string,
	): Promise<void>;
	/** Drops cached sets for one member (any org when orgId is omitted). */
	invalidateMember(userId: string, orgId?: string): Promise<void>;
	/** Role definitions changed: every cached set may be stale. */
	invalidateAll(): Promise<void>;
}

/** A cached set as stored in the shared cache, with the version it was computed under. */
interface StoredPermissions {
	version: string;
	grants: EffectivePermissions["grants"];
	denies: string[];
	roles: string[];
}

/** What was invalidated: one member (in one org, or everywhere), or everything. */
export type PermissionInvalidation =
	| { kind: "member"; userId: string; orgId?: string }
	| { kind: "all" };

/**
 * What the permission cache uses of a `@tatara/cache` Cache, spelled out so authz needs no import
 * of it (an ejected copy must compile without the cache package); `getMany` is optional for
 * caches that predate it.
 */
export interface PermissionSharedCache {
	get<T>(key: string): Promise<T | null>;
	getMany?<T>(keys: string[]): Promise<(T | null)[]>;
	set<T>(key: string, value: T, options?: { ttlMs?: number }): Promise<void>;
	increment(key: string, options?: { by?: number; ttlMs?: number }): Promise<number>;
}

export interface PermissionCacheOptions {
	sharedCache?: PermissionSharedCache;
	localTtlMs?: number;
	/** after every invalidation, e.g. to drop a revoked member's realtime connections */
	onInvalidate?: (event: PermissionInvalidation) => void | Promise<void>;
	/** a shared-cache failure; the check reads the store instead of failing */
	onError?: (error: unknown) => void;
}

/**
 * Permission cache with optional shared backend.
 *
 * When `sharedCache` is provided, uses versioned entries: global, per-org, per-member-in-org and
 * per-member counters in the shared cache that invalidation bumps. A cached entry records all
 * four and counts only while they still match, so any bump invalidates every process at once. A
 * check reads the counters and the entry in one round trip (`getMany`). A very short local in-memory layer (≤1 s,
 * configurable via `localTtlMs`) absorbs hot paths. A failing shared cache is reported through
 * `onError` and the check falls back to the store; it never fails a check.
 *
 * Without a shared cache, behaviour stays as today: an in-process Map with the full `ttlMs`.
 * This means invalidation only clears the local process — with several API replicas, a revoked
 * role or overlay keeps working on the other replicas for up to `ttlMs`.
 */
export function createPermissionCache(
	ttlMs: number,
	options: PermissionCacheOptions = {},
): PermissionCache {
	const { sharedCache, localTtlMs = 1000, onInvalidate, onError } = options;
	const notify = async (event: PermissionInvalidation) => {
		await onInvalidate?.(event);
	};

	if (!sharedCache) {
		// No shared cache: in-process only
		const entries = new Map<string, { value: EffectivePermissions; expires: number }>();
		const key = (orgId: string, userId: string, roles: string[]) =>
			`${orgId}:${userId}:${[...roles].sort().join(",")}`;
		return {
			async get(orgId, userId, roles) {
				const entry = entries.get(key(orgId, userId, roles));
				if (!entry || entry.expires < Date.now()) return {};
				return { value: entry.value };
			},
			async set(orgId, userId, roles, value) {
				if (entries.size > 10_000) entries.clear();
				entries.set(key(orgId, userId, roles), { value, expires: Date.now() + ttlMs });
			},
			async invalidateMember(userId, orgId) {
				for (const k of entries.keys()) {
					const [o, u] = k.split(":");
					if (u === userId && (!orgId || o === orgId)) entries.delete(k);
				}
				await notify({ kind: "member", userId, ...(orgId ? { orgId } : {}) });
			},
			async invalidateAll() {
				entries.clear();
				await notify({ kind: "all" });
			},
		};
	}

	// Shared cache with versioned entries + short local layer
	const shared = sharedCache;
	const localCache = new Map<
		string,
		{ value: EffectivePermissions; version: string; expires: number }
	>();
	const GLOBAL = "authz:v";
	const orgKey = (orgId: string) => `authz:v:o:${orgId}`;
	const memberKey = (orgId: string, userId: string) => `authz:v:m:${orgId}:${userId}`;
	const userKey = (userId: string) => `authz:v:u:${userId}`;
	// one entry per member and roles; it records the counters it was computed under
	const permKey = (orgId: string, userId: string, roles: string[]) =>
		`authz:p2:${orgId}:${userId}:${[...roles].sort().join(",")}`;
	const localKey = (orgId: string, userId: string, roles: string[]) =>
		`${orgId}:${userId}:${[...roles].sort().join(",")}`;

	/** the counters a cached set depends on (a bump of any one changes the version), and the entry */
	async function read(
		orgId: string,
		userId: string,
		roles: string[],
	): Promise<{ version: string; stored: StoredPermissions | null }> {
		const keys = [
			GLOBAL,
			orgKey(orgId),
			memberKey(orgId, userId),
			userKey(userId),
			permKey(orgId, userId, roles),
		];
		const values = shared.getMany
			? await shared.getMany<unknown>(keys)
			: await Promise.all(keys.map((key) => shared.get<unknown>(key)));
		const version = values
			.slice(0, 4)
			.map((n) => n ?? 0)
			.join(".");
		return { version, stored: (values[4] as StoredPermissions | null | undefined) ?? null };
	}

	async function bump(key: string): Promise<void> {
		try {
			await shared.increment(key);
		} catch (error) {
			// the change is already written: report it (other processes may be stale for up to
			// ttlMs) rather than fail it
			onError?.(error);
		}
	}

	const serialize = (value: EffectivePermissions, version: string): StoredPermissions => ({
		version,
		grants: value.grants,
		denies: Array.from(value.denies),
		roles: value.roles,
	});
	const deserialize = (serialized: StoredPermissions): EffectivePermissions => ({
		grants: serialized.grants,
		denies: new Set(serialized.denies),
		roles: serialized.roles,
	});

	return {
		async get(orgId, userId, roles) {
			try {
				const { version: current, stored } = await read(orgId, userId, roles);
				const local = localCache.get(localKey(orgId, userId, roles));
				if (local && local.expires >= Date.now() && local.version === current)
					return { value: local.value, version: current };
				if (stored?.version !== current) return { version: current };
				const value = deserialize(stored);
				localCache.set(localKey(orgId, userId, roles), {
					value,
					version: current,
					expires: Date.now() + localTtlMs,
				});
				return { value, version: current };
			} catch (error) {
				onError?.(error);
				return {};
			}
		},

		async set(orgId, userId, roles, value, versionArg) {
			try {
				const current = versionArg ?? (await read(orgId, userId, roles)).version;
				await shared.set(permKey(orgId, userId, roles), serialize(value, current), { ttlMs });
				if (localCache.size > 10_000) localCache.clear();
				localCache.set(localKey(orgId, userId, roles), {
					value,
					version: current,
					expires: Date.now() + localTtlMs,
				});
			} catch (error) {
				onError?.(error);
			}
		},

		async invalidateMember(userId, orgId) {
			await bump(orgId ? memberKey(orgId, userId) : userKey(userId));
			for (const k of localCache.keys()) {
				const [o, u] = k.split(":");
				if (u === userId && (!orgId || o === orgId)) localCache.delete(k);
			}
			await notify({ kind: "member", userId, ...(orgId ? { orgId } : {}) });
		},

		async invalidateAll() {
			await bump(GLOBAL);
			localCache.clear();
			await notify({ kind: "all" });
		},
	};
}
