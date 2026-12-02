---
"@tatara/entitlements": minor
"@tatara/cli": minor
---

Add `@tatara/entitlements` and the `entitlements` add-on: features and limits declared per module in `entitlements/index.ts` (discovered through a tatara.json `registries` entry the add-on writes), granted by plans and per-org overrides that may expire, resolved with a cache that a shared `@tatara/cache` invalidates across processes. `requireFeature` / `enforceLimit` answer 403 `ENTITLEMENT_FEATURE_DENIED` / `ENTITLEMENT_LIMIT_EXCEEDED`; Drizzle (Postgres, MySQL) and Prisma tables, `GET /api/entitlements/me`, admin-app routes for plans and overrides, and `entitlements:plan` / `entitlements:override` commands. `tatara add` now merges the registries an add-on declares into tatara.json.
