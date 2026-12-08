# @tatara/entitlements

Part of [tatara](https://github.com/mohammed-bageri/tatara). What each organization may use:
**features** (on/off) and **limits** (numeric ceilings, `null` = unlimited), granted by **plans**
and changed per org by **overrides** (grant, revoke or a new limit, optionally expiring).
Billing, prices and payment providers stay in the app: it tells entitlements an org's plan.

```ts
// src/modules/recruitment/entitlements/index.ts (discovered by `tatara sync`)
import { defineEntitlements } from "@tatara/entitlements";

export default defineEntitlements({
	features: { recruitment: { label: "Recruitment", resources: ["job", "candidate"] } },
	limits: { seats: { label: "Seats", usage: (orgId) => countMembers(orgId) } },
});
```

```ts
// src/core/entitlements/index.ts
import { createEntitlements, mergeEntitlements } from "@tatara/entitlements";
import { drizzleEntitlementsStore } from "@tatara/entitlements/drizzle";

export const entitlements = createEntitlements<FeatureKey, LimitKey>({
	store: drizzleEntitlementsStore(db, tables),
	catalog: mergeEntitlements(...slices),
	planOf: (orgId) => activePlanKey(orgId), // optional: else the store's org plan
	sharedCache: cache, // optional @tatara/cache: invalidation reaches every process
});

// routes
middleware: [entitlements.requireFeature("recruitment")]; // 403 ENTITLEMENT_FEATURE_DENIED
middleware: [entitlements.enforceLimit("seats")]; // 403 ENTITLEMENT_LIMIT_EXCEEDED

// services, jobs, realtime
await entitlements.hasFeature(orgId, "recruitment");
await entitlements.checkLimit(orgId, "seats"); // { allowed, limit, used, remaining }
await entitlements.orgsWithFeature(orgIds, "recruitment");

// control plane: every change invalidates the cache
await entitlements.setPlanGrant("pro", { key: "seats", limit: 50 });
await entitlements.setOrgPlan(orgId, "pro");
await entitlements.setOverride(orgId, { key: "recruitment", expiresAt: trialEnd });
```

Resolution: the plan's grants, then the org's live overrides (an override wins), then the
catalog's `default` (features off, limits 0). A disabled limit is 0.

- `entitlementRoutes(entitlements)`: `GET /catalog`, `GET /me` for the caller's org.
- `entitlementAdminRoutes(entitlements)`: plans, org plans and overrides for any org. They have no
  guard of their own; mount them on the admin app or pass `use`.
- `deniedResources(catalog, features)`: permission resources to strip from a caller whose org
  lacks the feature that owns them.
- `enforce: false` (or a function of the org) reports denials to `onDenied` and lets them
  through, for a dark launch.
- Stores: `@tatara/entitlements/drizzle`, `/prisma`, and `memoryEntitlementsStore()` from
  `/testing`. Commands `entitlements:plan` and `entitlements:override` come from `/commands`.
