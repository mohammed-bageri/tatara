import { createEntitlements, type FeatureKeysOf, type LimitKeysOf, mergeEntitlements } from "@tatara/entitlements";
import { drizzleEntitlementsStore } from "@tatara/entitlements/drizzle";
import * as tables from "#core/entitlements/db/entitlements.schema";
import { db } from "#core/db/client";
import { entitlements as slices } from "#generated/entitlements";
// tatara:slot imports

type Slice = (typeof slices)[number];
export type FeatureKey = FeatureKeysOf<Slice>;
export type LimitKey = LimitKeysOf<Slice>;

/** The app's entitlements: its tables (entitlements.schema.ts) and every module's entitlements/index.ts. */
export const entitlements = createEntitlements<FeatureKey, LimitKey>({
	store: drizzleEntitlementsStore(db, tables),
	catalog: mergeEntitlements(...slices),
	// tatara:slot options
});

export const { checkLimit, enforceLimit, hasFeature, requireFeature } = entitlements;
