import { createEntitlements, type FeatureKeysOf, type LimitKeysOf, mergeEntitlements } from "@tatara/entitlements";
import { prismaEntitlementsStore } from "@tatara/entitlements/prisma";
import { db } from "#core/db/client";
import { entitlements as slices } from "#generated/entitlements";
// tatara:slot imports

type Slice = (typeof slices)[number];
export type FeatureKey = FeatureKeysOf<Slice>;
export type LimitKey = LimitKeysOf<Slice>;

/** The app's entitlements: its tables (prisma/models/entitlements.prisma) and every module's entitlements/index.ts. */
export const entitlements = createEntitlements<FeatureKey, LimitKey>({
	store: prismaEntitlementsStore(db),
	catalog: mergeEntitlements(...slices),
	// tatara:slot options
});

export const { checkLimit, enforceLimit, hasFeature, requireFeature } = entitlements;
