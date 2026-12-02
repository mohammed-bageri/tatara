/** A label and description in another language, by locale (e.g. `{ ar: { label: "…" } }`). */
export type EntitlementLabels = Record<string, { label: string; description?: string }>;

/** A boolean capability, e.g. a product area: on or off per org. */
export interface FeatureSpec {
	readonly label?: string;
	readonly description?: string;
	readonly labels?: EntitlementLabels;
	/** on when neither the org's plan nor an override says otherwise (default false) */
	readonly default?: boolean;
	/**
	 * Permission resources this feature owns. While an org lacks the feature, `deniedResources`
	 * names them, so the app can strip those grants and the UI hides what the API would refuse.
	 */
	readonly resources?: readonly string[];
}

/** A numeric ceiling, e.g. seats or projects. A limit of `null` is unlimited. */
export interface LimitSpec {
	readonly label?: string;
	readonly description?: string;
	readonly labels?: EntitlementLabels;
	/** the ceiling when neither the plan nor an override sets one (default 0) */
	readonly default?: number | null;
	/** the org's current usage; `enforceLimit` uses it unless the route passes its own `count` */
	readonly usage?: (orgId: string) => Promise<number> | number;
}

export type FeatureSpecs = Record<string, FeatureSpec>;
export type LimitSpecs = Record<string, LimitSpec>;

/** One module's entitlements, the default export of its `entitlements/index.ts`. */
export interface EntitlementSlice<
	F extends FeatureSpecs = FeatureSpecs,
	L extends LimitSpecs = LimitSpecs,
> {
	readonly features?: F;
	readonly limits?: L;
}

/** Feature keys of one slice (or a union of slices), for typed `requireFeature(...)`. */
export type FeatureKeysOf<S> =
	S extends EntitlementSlice<infer F, LimitSpecs> ? keyof F & string : never;

/** Limit keys of one slice (or a union of slices), for typed `enforceLimit(...)`. */
export type LimitKeysOf<S> =
	S extends EntitlementSlice<FeatureSpecs, infer L> ? keyof L & string : never;

/** Declares a module's features and limits; keys stay literal so the app's key types are exact. */
export function defineEntitlements<
	const F extends FeatureSpecs = Record<never, FeatureSpec>,
	const L extends LimitSpecs = Record<never, LimitSpec>,
>(slice: { features?: F; limits?: L }): EntitlementSlice<F, L> {
	return slice;
}

export interface EntitlementCatalog {
	features: Record<string, FeatureSpec>;
	limits: Record<string, LimitSpec>;
}

/** Merges every module's slice; a key may be declared once, as a feature or as a limit. */
export function mergeEntitlements(...slices: EntitlementSlice[]): EntitlementCatalog {
	const features: Record<string, FeatureSpec> = {};
	const limits: Record<string, LimitSpec> = {};
	const seen = new Set<string>();
	const claim = (key: string) => {
		if (seen.has(key)) throw new Error(`Entitlement "${key}" is declared twice`);
		seen.add(key);
	};
	for (const slice of slices) {
		for (const [key, spec] of Object.entries(slice.features ?? {})) {
			claim(key);
			features[key] = spec;
		}
		for (const [key, spec] of Object.entries(slice.limits ?? {})) {
			claim(key);
			limits[key] = spec;
		}
	}
	return { features, limits };
}

export function kindOf(catalog: EntitlementCatalog, key: string): "feature" | "limit" | null {
	if (Object.hasOwn(catalog.features, key)) return "feature";
	if (Object.hasOwn(catalog.limits, key)) return "limit";
	return null;
}

/**
 * Permission resources owned by features the org lacks, minus any a feature it has also owns:
 * the grants to strip from the caller's permission set.
 */
export function deniedResources(
	catalog: EntitlementCatalog,
	enabledFeatures: Iterable<string>,
): Set<string> {
	const enabled = new Set(enabledFeatures);
	const kept = new Set<string>();
	const denied = new Set<string>();
	for (const [key, spec] of Object.entries(catalog.features)) {
		for (const resource of spec.resources ?? []) (enabled.has(key) ? kept : denied).add(resource);
	}
	for (const resource of kept) denied.delete(resource);
	return denied;
}
