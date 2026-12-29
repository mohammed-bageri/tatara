# @tatara/entitlements

## 0.2.1

### Patch Changes

- Updated dependencies [14581b9]
- Updated dependencies [14581b9]
  - @tatara/auth@0.10.0

## 0.2.0

### Minor Changes

- 79bbb32: Require Hono 5 (`hono@^5`). In app code, `c.req.json()` now returns `unknown` and `c.req.query()` values may be `undefined`; signed cookies issued under Hono 4 no longer verify. See Hono's migration guide.

### Patch Changes

- Updated dependencies [79bbb32]
- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0
  - @tatara/http@0.10.0
  - @tatara/auth@0.9.0
  - @tatara/cache@0.3.1

## 0.1.0

### Minor Changes

- 63f12a9: Add `@tatara/entitlements` and the `entitlements` add-on: features and limits declared per module in `entitlements/index.ts` (discovered through a tatara.json `registries` entry the add-on writes), granted by plans and per-org overrides that may expire, resolved with a cache that a shared `@tatara/cache` invalidates across processes. `requireFeature` / `enforceLimit` answer 403 `ENTITLEMENT_FEATURE_DENIED` / `ENTITLEMENT_LIMIT_EXCEEDED`; Drizzle (Postgres, MySQL) and Prisma tables, `GET /api/entitlements/me`, admin-app routes for plans and overrides, and `entitlements:plan` / `entitlements:override` commands. `tatara add` now merges the registries an add-on declares into tatara.json.

### Patch Changes

- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/auth@0.8.0
  - @tatara/cache@0.3.0
  - @tatara/http@0.9.0
  - @tatara/core@0.2.3
