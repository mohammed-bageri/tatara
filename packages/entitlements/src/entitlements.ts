import { OrgRequiredError, type Principal } from "@tatara/auth";
import type { Cache } from "@tatara/cache";
import { BusinessRuleError, ForbiddenError, UnauthorizedError } from "@tatara/http";
import type { Context, Env, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import {
	createEntitlementCache,
	type EntitlementCacheOptions,
	type EntitlementInvalidation,
} from "./cache.ts";
import { type EntitlementCatalog, kindOf } from "./catalog.ts";
import { isLive, resolveEntitlements, withinLimit } from "./resolve.ts";
import type { EffectiveEntitlements, EntitlementsStore, Grant, OverrideRow } from "./types.ts";

/** 403 ENTITLEMENT_FEATURE_DENIED: the org's plan and overrides don't include the feature. */
export class FeatureDeniedError extends ForbiddenError {
	readonly feature: string;
	constructor(feature: string) {
		super(`Your plan does not include ${feature}`, {
			code: "ENTITLEMENT_FEATURE_DENIED",
			details: { feature },
		});
		this.feature = feature;
	}
}

/** 403 ENTITLEMENT_LIMIT_EXCEEDED: the org is at its ceiling for the limit. */
export class LimitExceededError extends ForbiddenError {
	readonly limitKey: string;
	constructor(key: string, limit: number, used: number) {
		super(`You have reached your plan's limit for ${key}`, {
			code: "ENTITLEMENT_LIMIT_EXCEEDED",
			details: { limit: key, max: limit, used },
		});
		this.limitKey = key;
	}
}

/** A denied check, reported whether or not it was enforced. */
export type DeniedEvent =
	| { kind: "feature"; orgId: string; key: string; enforced: boolean }
	| { kind: "limit"; orgId: string; key: string; limit: number; used: number; enforced: boolean };

export interface EntitlementsOptions {
	store: EntitlementsStore;
	catalog: EntitlementCatalog;
	/**
	 * The org's plan key, e.g. from the app's subscriptions. Without it the store's org plan is
	 * used (`setOrgPlan`).
	 */
	planOf?: (orgId: string) => Promise<string | null> | string | null;
	/** the plan of an org that has none */
	defaultPlan?: string;
	/** how long a resolved org is cached (default 60 s) */
	cacheTtlMs?: number;
	/** shared across processes; without it each process caches on its own */
	sharedCache?: Cache;
	/** the in-memory layer in front of `sharedCache` (default 1 s) */
	localCacheTtlMs?: number;
	onInvalidate?: (event: EntitlementInvalidation) => void | Promise<void>;
	/** a shared-cache failure; resolution reads the store instead, so log it */
	onCacheError?: EntitlementCacheOptions["onError"];
	/** single-tenant apps: the org every check runs in */
	singleTenant?: string;
	/**
	 * false: denied checks are reported to `onDenied` and let through (a dark launch). A function
	 * decides per org. Default true.
	 */
	enforce?: boolean | ((orgId: string) => boolean);
	onDenied?: (event: DeniedEvent) => void;
}

export interface GrantInput {
	key: string;
	/** default true */
	enabled?: boolean;
	/** limits only; null or omitted = unlimited */
	limit?: number | null;
}

export interface OverrideInput extends GrantInput {
	note?: string | null;
	expiresAt?: Date | null;
}

export interface LimitCheck {
	allowed: boolean;
	limit: number | null;
	used: number;
	/** null: unlimited */
	remaining: number | null;
}

export interface EnforceLimitOptions {
	/** current usage for the request; defaults to the limit's `usage` from the catalog */
	count?: (c: Context) => Promise<number> | number;
	/** how many the request adds (default 1) */
	by?: number | ((c: Context) => Promise<number> | number);
}

/** One key of `describe(orgId)`: what the org gets and why. */
export interface EntitlementView {
	key: string;
	kind: "feature" | "limit";
	label: string | null;
	enabled: boolean;
	limit: number | null;
	source: "override" | "plan" | "default";
	override: {
		enabled: boolean;
		limit: number | null;
		note: string | null;
		expiresAt: Date | null;
	} | null;
}

/**
 * Entitlements for one app: features and limits from its catalog, granted by plans and per-org
 * overrides. `F` and `L` are the app's generated key types.
 */
export function createEntitlements<F extends string = string, L extends string = string>(
	options: EntitlementsOptions,
) {
	const { store, catalog } = options;
	const cache = createEntitlementCache(options.cacheTtlMs ?? 60_000, {
		sharedCache: options.sharedCache,
		localTtlMs: options.localCacheTtlMs,
		onInvalidate: options.onInvalidate,
		onError: options.onCacheError,
	});

	async function planFor(orgId: string): Promise<string | null> {
		const plan = options.planOf ? await options.planOf(orgId) : await store.orgPlan(orgId);
		return plan ?? options.defaultPlan ?? null;
	}

	/** The org's resolved entitlements, cached. */
	async function effective(orgId: string): Promise<EffectiveEntitlements<F, L>> {
		const cached = await cache.get(orgId);
		if (cached) return cached as EffectiveEntitlements<F, L>;
		const plan = await planFor(orgId);
		const [planGrants, overrides] = await Promise.all([
			plan ? store.planGrants(plan) : Promise.resolve([]),
			store.listOverrides(orgId),
		]);
		const value = resolveEntitlements(catalog, { orgId, plan, planGrants, overrides }, new Date());
		await cache.set(orgId, value);
		return value as EffectiveEntitlements<F, L>;
	}

	const enforced = (orgId: string) =>
		typeof options.enforce === "function" ? options.enforce(orgId) : options.enforce !== false;

	async function hasFeature(orgId: string, key: F): Promise<boolean> {
		return (await effective(orgId)).features.includes(key);
	}

	/** The org's ceiling for a limit; null = unlimited. */
	async function limitOf(orgId: string, key: L): Promise<number | null> {
		return (await effective(orgId)).limits[key] ?? null;
	}

	/** Current usage from the catalog's `usage` counter. */
	async function usage(orgId: string, key: L): Promise<number> {
		const counter = catalog.limits[key]?.usage;
		if (!counter) throw new Error(`Limit "${key}" has no usage counter in its entitlements file`);
		return counter(orgId);
	}

	/** Whether `by` more fits under the limit; `used` defaults to the catalog's usage counter. */
	async function checkLimit(
		orgId: string,
		key: L,
		check: { used?: number; by?: number } = {},
	): Promise<LimitCheck> {
		const limit = await limitOf(orgId, key);
		const used = check.used ?? (limit === null ? 0 : await usage(orgId, key));
		return {
			allowed: withinLimit(limit, used, check.by ?? 1),
			limit,
			used,
			remaining: limit === null ? null : Math.max(0, limit - used),
		};
	}

	/** Throws FeatureDeniedError unless the org has the feature (or enforcement is off for it). */
	async function assertFeature(orgId: string, key: F): Promise<void> {
		if (await hasFeature(orgId, key)) return;
		const enforce = enforced(orgId);
		options.onDenied?.({ kind: "feature", orgId, key, enforced: enforce });
		if (enforce) throw new FeatureDeniedError(key);
	}

	/** Throws LimitExceededError unless `by` more fits (or enforcement is off for the org). */
	async function assertWithinLimit(
		orgId: string,
		key: L,
		check: { used?: number; by?: number } = {},
	): Promise<void> {
		const result = await checkLimit(orgId, key, check);
		if (result.allowed || result.limit === null) return;
		const enforce = enforced(orgId);
		options.onDenied?.({
			kind: "limit",
			orgId,
			key,
			limit: result.limit,
			used: result.used,
			enforced: enforce,
		});
		if (enforce) throw new LimitExceededError(key, result.limit, result.used);
	}

	/** The orgs among `orgIds` that have the feature, e.g. for a scheduled job. */
	async function orgsWithFeature(orgIds: readonly string[], key: F): Promise<string[]> {
		const flags = await Promise.all(orgIds.map((orgId) => hasFeature(orgId, key)));
		return orgIds.filter((_, i) => flags[i]);
	}

	/** The org a request acts in: 401 without a principal, 400 ORG_REQUIRED without an org. */
	function orgOf(c: { get(key: "principal"): Principal | null }): string {
		const principal = c.get("principal");
		if (!principal) throw new UnauthorizedError();
		const orgId = principal.orgId ?? options.singleTenant;
		if (!orgId) throw new OrgRequiredError();
		return orgId;
	}

	function assertKind(key: string, kind: "feature" | "limit"): void {
		if (kindOf(catalog, key) !== kind) throw new Error(`"${key}" is not a ${kind} in the catalog`);
	}

	/** 403 ENTITLEMENT_FEATURE_DENIED unless the caller's org has the feature. */
	function requireFeature(key: F): MiddlewareHandler<Env> {
		assertKind(key, "feature");
		const handler = createMiddleware<{ Variables: { principal: Principal | null } }>(
			async (c, next) => {
				await assertFeature(orgOf(c), key);
				await next();
			},
		);
		// typed as adding nothing to the env, so routes keep the app's context types
		return handler as unknown as MiddlewareHandler<Env>;
	}

	/** 403 ENTITLEMENT_LIMIT_EXCEEDED when the request would take the org past the limit. */
	function enforceLimit(key: L, limitOptions: EnforceLimitOptions = {}): MiddlewareHandler<Env> {
		assertKind(key, "limit");
		if (!limitOptions.count && !catalog.limits[key]?.usage)
			throw new Error(`enforceLimit("${key}") needs a count, or a usage counter in the catalog`);
		const handler = createMiddleware<{ Variables: { principal: Principal | null } }>(
			async (c, next) => {
				const orgId = orgOf(c);
				// unlimited: nothing to count
				if ((await limitOf(orgId, key)) !== null) {
					const used = limitOptions.count
						? await limitOptions.count(c as unknown as Context)
						: await usage(orgId, key);
					const by =
						typeof limitOptions.by === "function"
							? await limitOptions.by(c as unknown as Context)
							: limitOptions.by;
					await assertWithinLimit(orgId, key, { used, by });
				}
				await next();
			},
		);
		return handler as unknown as MiddlewareHandler<Env>;
	}

	function toGrant(input: GrantInput): Grant {
		const kind = kindOf(catalog, input.key);
		if (!kind)
			throw new BusinessRuleError("UNKNOWN_ENTITLEMENT", `Unknown entitlement "${input.key}"`);
		const limit = input.limit ?? null;
		if (kind === "feature" && limit !== null)
			throw new BusinessRuleError(
				"INVALID_ENTITLEMENT",
				`"${input.key}" is a feature: it takes no limit`,
			);
		if (limit !== null && !(Number.isSafeInteger(limit) && limit >= 0))
			throw new BusinessRuleError("INVALID_ENTITLEMENT", "A limit is a whole number of 0 or more");
		return { key: input.key, enabled: input.enabled ?? true, limit };
	}

	/** Sets what a plan grants for one key; every org on the plan sees it. */
	async function setPlanGrant(plan: string, input: GrantInput): Promise<Grant> {
		const grant = toGrant(input);
		await store.setPlanGrant(plan, grant);
		await cache.invalidateAll();
		return grant;
	}

	async function removePlanGrant(plan: string, key: string): Promise<boolean> {
		const removed = await store.removePlanGrant(plan, key);
		if (removed) await cache.invalidateAll();
		return removed;
	}

	/** Puts the org on a plan (null: none). With `planOf`, the app's own source wins. */
	async function setOrgPlan(orgId: string, plan: string | null): Promise<void> {
		await store.setOrgPlan(orgId, plan);
		await cache.invalidateOrg(orgId);
	}

	/** Grants, revokes or changes a limit for one org, until `expiresAt` when given. */
	async function setOverride(orgId: string, input: OverrideInput): Promise<OverrideRow> {
		const grant = toGrant(input);
		const row = await store.setOverride({
			orgId,
			...grant,
			note: input.note ?? null,
			expiresAt: input.expiresAt ?? null,
		});
		await cache.invalidateOrg(orgId);
		return row;
	}

	async function removeOverride(orgId: string, key: string): Promise<boolean> {
		const removed = await store.removeOverride(orgId, key);
		if (removed) await cache.invalidateOrg(orgId);
		return removed;
	}

	/** Every catalog key with what the org gets and where it comes from, for an admin view. */
	async function describe(orgId: string): Promise<{
		orgId: string;
		plan: string | null;
		entitlements: EntitlementView[];
	}> {
		const now = new Date();
		const [ent, overrides] = await Promise.all([effective(orgId), store.listOverrides(orgId)]);
		const planGrants = ent.plan ? await store.planGrants(ent.plan) : [];
		const live = new Map(overrides.filter((o) => isLive(o, now)).map((o) => [o.key, o]));
		const fromPlan = new Map(planGrants.map((g) => [g.key, g]));
		const view = (key: string, kind: "feature" | "limit", label?: string): EntitlementView => {
			const o = live.get(key);
			return {
				key,
				kind,
				label: label ?? null,
				enabled:
					kind === "feature"
						? (ent.features as string[]).includes(key)
						: (ent.limits as Record<string, number | null>)[key] !== 0,
				limit:
					kind === "limit" ? ((ent.limits as Record<string, number | null>)[key] ?? null) : null,
				source: o ? "override" : fromPlan.has(key) ? "plan" : "default",
				override: o
					? { enabled: o.enabled, limit: o.limit, note: o.note, expiresAt: o.expiresAt }
					: null,
			};
		};
		return {
			orgId,
			plan: ent.plan,
			entitlements: [
				...Object.entries(catalog.features).map(([key, spec]) => view(key, "feature", spec.label)),
				...Object.entries(catalog.limits).map(([key, spec]) => view(key, "limit", spec.label)),
			],
		};
	}

	return {
		store,
		catalog,
		orgOf,
		effective,
		hasFeature,
		limitOf,
		usage,
		checkLimit,
		assertFeature,
		assertWithinLimit,
		orgsWithFeature,
		requireFeature,
		enforceLimit,
		describe,
		listPlans: () => store.listPlans(),
		setPlanGrant,
		removePlanGrant,
		orgPlan: planFor,
		setOrgPlan,
		listOverrides: (orgId: string) => store.listOverrides(orgId),
		setOverride,
		removeOverride,
		invalidateOrg: cache.invalidateOrg,
		invalidateAll: cache.invalidateAll,
	};
}

export type Entitlements<F extends string = string, L extends string = string> = ReturnType<
	typeof createEntitlements<F, L>
>;
