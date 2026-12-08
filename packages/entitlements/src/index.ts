/** @tatara/entitlements: features and limits per org, granted by plans and overrides. */
export {
	createEntitlementCache,
	type EntitlementCache,
	type EntitlementCacheOptions,
	type EntitlementInvalidation,
} from "./cache.ts";
export {
	defineEntitlements,
	deniedResources,
	type EntitlementCatalog,
	type EntitlementLabels,
	type EntitlementSlice,
	type FeatureKeysOf,
	type FeatureSpec,
	type FeatureSpecs,
	type LimitKeysOf,
	type LimitSpec,
	type LimitSpecs,
	mergeEntitlements,
} from "./catalog.ts";
export {
	createEntitlements,
	type DeniedEvent,
	type EnforceLimitOptions,
	type Entitlements,
	type EntitlementsOptions,
	type EntitlementView,
	FeatureDeniedError,
	type GrantInput,
	type LimitCheck,
	LimitExceededError,
	type OverrideInput,
} from "./entitlements.ts";
export { resolveEntitlements, withinLimit } from "./resolve.ts";
export {
	type EntitlementRoutesOptions,
	entitlementAdminRoutes,
	entitlementRoutes,
} from "./routes.ts";
export type {
	EffectiveEntitlements,
	EntitlementsStore,
	Grant,
	OverrideRow,
	OverrideWrite,
} from "./types.ts";
