# @tatara/authz

## 0.14.0

### Minor Changes

- 14581b9: `Principal.limit`: permissions a credential may use at most. Access is what the caller's roles allow and the limit allows, so a connected app never gets more than its person has. `scopes` (API keys) work as before. `requireRole` refuses a limited credential, because its limit names permissions and not roles.

### Patch Changes

- Updated dependencies [14581b9]
- Updated dependencies [14581b9]
  - @tatara/auth@0.10.0

## 0.13.0

### Minor Changes

- 79bbb32: Require Hono 5 (`hono@^5`). In app code, `c.req.json()` now returns `unknown` and `c.req.query()` values may be `undefined`; signed cookies issued under Hono 4 no longer verify. See Hono's migration guide.

### Patch Changes

- Updated dependencies [79bbb32]
- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0
  - @tatara/http@0.10.0
  - @tatara/auth@0.9.0
  - @tatara/cache@0.3.1
  - @tatara/db@0.5.1

## 0.12.0

### Minor Changes

- 63f12a9: API keys: `createApiKeys({ store })` issues `tk_<id>_<secret>` keys (only a hash stored), org-bound, with scopes, expiry, revoke and throttled `lastUsedAt`; `resolver` reads `x-api-key` or a `Bearer tk_…` and yields a `kind: "service"` principal. `apiKeyRoutes(keys, { read, manage, orgOf, refusedScopes })` lists, creates and revokes. `Principal.scopes`: authz grants a principal with scopes exactly those (scoped actions at `org` unless named) and nothing from roles or overlays; `authz.refusedScopes(principal, scopes, except)` says which a creator may not hand out.
- 63f12a9: Add `@tatara/audit`: an org-scoped, append-only log. `audit(tx, entry)` writes inside the caller's transaction (or on its own without one); actions are declared per module with `defineAuditActions` and an action outside the catalog throws; the actor comes from the request's principal (user or service) or is the system. `list(orgId, { actorId, actorKind, actions: ["projects.*"], targetKind, targetId, from, to, cursor, limit })` pages newest first; `purge()` and the `audit:purge` command apply `retentionDays` (365). A `dedupeKey` the org already has is dropped. Drizzle (Postgres, MySQL) and Prisma stores, a memory store for tests, and `auditRoutes(audit, { guard })` (`GET /`, `GET /actions`). `@tatara/authz` gains `onAudit`, called after each change is written to its own log; `fromAuthzChange` and `authzAuditActions` map those changes into the audit log.
- 63f12a9: Breaking: assigning roles needs `member:assign-roles` and granting/denying overlays needs `member:grant` (was `member:update`). The built-in `admin` role gets both; app-defined built-in roles that should hand out access must add them.
  
  Fixes: a revoke racing a permission read could be cached for the cache TTL; Drizzle `createRole`/`updateRole` now run in a transaction; `assignRole` refuses users the app says cannot hold roles. `/authorization/audit` takes `cursor` and `limit`. `OrgRequiredError` is the one from `@tatara/auth`.

### Patch Changes

- 63f12a9: Role grants and overlays made without an acting user (CLI commands, org-creation hooks) are audited as `system` instead of not at all.
- 63f12a9: `addRolesToMembers` reads and writes every member in one step each through new optional `AuthzStore` methods (`memberRoleIds`, `addMemberRoles`, `writeAudits`), implemented by the memory, Drizzle and Prisma stores: 100 members take 4 store calls instead of 701. A store without them goes member by member as before, and a failed batch write falls back to it so each failing member is skipped with its reason.
- 63f12a9: The shared permission cache type is spelled out instead of imported from `@tatara/cache`, so an ejected authz compiles in apps without the cache add-on.
- 63f12a9: `cache.getMany(keys)` reads many keys in one round trip (Redis `MGET`, one Postgres query); a `CacheStore` without the new optional `getMany` falls back to one `get` per key. With a shared cache, an authz check now reads its four version counters and the cached permission set in one `getMany` instead of 4–5 commands over two round trips (`pnpm bench:authz`: about 200–330 → 80–90 µs per check on a local Redis). Cached sets move to `authz:p2:` keys; old entries expire on their own.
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
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/auth@0.8.0
  - @tatara/cache@0.3.0
  - @tatara/http@0.9.0
  - @tatara/core@0.2.3
  - @tatara/db@0.5.0

## 0.11.5

### Patch Changes

- Updated dependencies [74c71d9]
- Updated dependencies [74c71d9]
  - @tatara/http@0.8.0
  - @tatara/db@0.4.0
  - @tatara/auth@0.7.1

## 0.11.4

### Patch Changes

- Updated dependencies [d62c8a1]
  - @tatara/auth@0.7.0

## 0.11.3

### Patch Changes

- Updated dependencies [60bffa9]
  - @tatara/http@0.7.0
  - @tatara/auth@0.6.1

## 0.11.2

### Patch Changes

- Updated dependencies [a15c818]
  - @tatara/auth@0.6.0

## 0.11.1

### Patch Changes

- Updated dependencies [617cd51]
  - @tatara/auth@0.5.0

## 0.11.0

### Minor Changes

- 7f7c89f: `createApp({ redactPath })` hides path secrets from the request log. `requireOrg({ cookie })` falls back to a cookie when the header is missing. `requirePermission` answers 403 `PERMISSION_DENIED` with `details.permission` (was `FORBIDDEN`); the i18n template translates it.

### Patch Changes

- Updated dependencies [7f7c89f]
  - @tatara/http@0.6.0
  - @tatara/auth@0.4.0

## 0.10.2

### Patch Changes

- Updated dependencies [cbe1757]
  - @tatara/http@0.5.0
  - @tatara/db@0.3.3
  - @tatara/auth@0.3.3

## 0.10.1

### Patch Changes

- e3b78b2: 4xx errors take `(message?, { code?, details? })`: a specific code for the client (translated as `errors.<code>`), and details. NotFoundError's argument is its message now ("Job not found"); `tatara upgrade` rewrites existing calls (0.21 codemod). `realtime.attach(server, { channels, checkPermission, featureAllowed })` takes the channel checks, for apps whose authz lives in a module.
- Updated dependencies [e3b78b2]
  - @tatara/http@0.4.0
  - @tatara/auth@0.3.2

## 0.10.0

### Minor Changes

- a87e93e: Core holds no tables: new apps keep authz and events in src/modules/authz and src/modules/events, and `tatara upgrade` moves existing apps there (0.20 codemod). `tatara check` lets a module import another module's tables (db/) as well as its services. `createI18n({ searchNamespaces: true })` finds a key without a namespace inside every namespace, so modules own their error strings. `tatara new --help` lists every add-on.

## 0.9.3

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.
- Updated dependencies [9b9ac7f]
  - @tatara/auth@0.3.1
  - @tatara/cache@0.2.1
  - @tatara/core@0.2.1
  - @tatara/db@0.3.2
  - @tatara/http@0.3.1

## 0.9.2

### Patch Changes

- Updated dependencies [22e28a7]
- Updated dependencies [1882c35]
- Updated dependencies [1882c35]
  - @tatara/auth@0.3.0
  - @tatara/core@0.2.0
  - @tatara/http@0.3.0
  - @tatara/db@0.3.1

## 0.9.1

### Patch Changes

- Updated dependencies [279dda4]
- Updated dependencies [279dda4]
  - @tatara/db@0.3.0
  - @tatara/http@0.2.0
  - @tatara/auth@0.2.2

## 0.9.0

### Minor Changes

- 1869750: Roles carry `labels`, their name and description in other languages (`{ ar: { name, description } }`), on custom roles and built-in ones (`systemRoles[].labels`, kept in sync). New authz tables get a nullable `labels` column; existing tables work without it until an app passes labels. `addOverlay` now checks `canHoldRoles` too.

## 0.8.0

### Minor Changes

- 6d7fa58: `syncSystemRoles` keeps a built-in role the code no longer has while a member still holds it (reported in `kept`, and `authz:sync-permissions` warns) instead of deleting it with that member's access. Stores implement `roleAssignmentCount(roleId)` (drizzle, prisma and memory do); a custom `AuthzStore` must add it.

## 0.7.0

### Minor Changes

- 0d5bd1a: Member and role operations apps had to write themselves:
  - `setMemberRoles` replaces a member's roles, writing and auditing only the difference, in one step.
  - `addRolesToMembers` adds roles to many members and reports the ones skipped.
  - `duplicateRole` copies a built-in or custom role.
  - `listUsersWithPermission` lists everyone a check would allow, read at decision time. It can take the caller's transaction, and needs the new `listMembers` option when a members-held role grants the permission.
  - `listAudit` pages with a cursor.
  - `syncSystemRoles` also deletes built-in roles the code no longer has, and reports them in `deleted`.
  - `createAuthz({ canHoldRoles })` lets the app refuse users who may not hold org roles.
  - `authzPlugin({ creatorRole })` takes several roles.
  
  `AuthzStore` gains `replaceMemberRoles` and `permissionHolders`, and `listAudit` takes a cursor. The drizzle, prisma and memory stores implement them; a custom store must add them.
- cfa034f: The shared permission cache invalidates correctly across processes: a cached set is keyed by a global, org, member-in-org and member version together, so `invalidateAll` reaches every process (it used to bump only orgs this process had cached) and a member's own bumps no longer mask an org-wide one (the key took the larger of two counters). `invalidateMember(userId)` without an org reaches other processes too. A failing shared cache never fails a check or a change: `onCacheError` reports it and the check reads the store. New `onInvalidate` option: called after every invalidation (e.g. to drop a revoked member's realtime connections).

### Patch Changes

- Updated dependencies [9f720bd]
  - @tatara/cache@0.2.0

## 0.6.0

### Minor Changes

- c0671ca: Add optional shared cache support with versioned keys
  
  The permission cache now accepts an optional `sharedCache` parameter (from `@tatara/cache`). When provided, uses versioned keys so invalidation on one process is seen by all others. A short local in-memory layer (≤1 s, configurable via `localCacheTtlMs`) absorbs hot paths. Without a shared cache, behaviour stays as today: an in-process Map with the full `cacheTtlMs`. This means invalidation only clears the local process — with several API replicas, a revoked role or overlay keeps working on the other replicas for up to `cacheTtlMs`.
  
  Breaking change: `PermissionCache` methods (`get`, `set`, `invalidateMember`, `invalidateAll`) are now async and return `Promise`.

### Patch Changes

- Updated dependencies [c0671ca]
  - @tatara/http@0.1.5

## 0.5.2

### Patch Changes

- 03d1428: `authzPlugin`: someone invited as `owner` gets the creator's role when they accept.

## 0.5.1

### Patch Changes

- 96f8522: `authzPlugin`: owners hold the creator's role. A member made `owner` later gets it, and an owner made `member` loses it. Authz roles given to someone who was never owner are left alone.

## 0.5.0

### Minor Changes

- d9f9578: Org access belongs to authz; better-auth's member role is membership only.
  
  - `authzPlugin(authz, options)` from `@tatara/authz/better-auth`: the creator of an org gets `admin`, a member removed or leaving loses their authz access, member roles are kept to `owner` and `member`, and `endpoints` puts better-auth's org endpoints behind authz permissions. Generated apps guard the member and invitation lists with `member:read`.
  - **Breaking:** built-in roles no longer follow better-auth's member role or user role. `SystemRole.heldBy` says who holds a role without an assignment: `"members"` (every member of the org) or `"identity"` (holders of that identity-provider role, e.g. `staff` or Keycloak roles). An org member's better-auth role `admin` no longer grants authz's `admin`.
  - `tatara upgrade` (0.13.0) adds `heldBy` to `member`, `staff`, and, in Keycloak apps, every role; it says how to move `auth.ts` to `authzPlugin`.

## 0.4.0

### Minor Changes

- 0d778b3: `authz.grantSystemRole(orgId, userId, key)`; generated apps with organizations make an org's creator its `admin` in their own `auth.ts` (and `authzOrganizationHooks` takes `creatorRole`). The notifier takes `allow({ userId, notification, channel, data })`, so the app decides who gets which channel. `sanitizeHtml` (`@tatara/core/html`, with `sanitize-html` installed). `tatara add <add-on…>` adds add-ons to an existing app. Observability registers in-thread ESM hooks (`module.registerHooks`) where Node has them, so Node 26 prints no deprecation; `@tatara/observability/hooks`.

### Patch Changes

- Updated dependencies [0d778b3]
  - @tatara/core@0.1.3

## 0.3.1

### Patch Changes

- 315003d: Operations. `@tatara/core`: a `deploy` command (commands with `phase: "deploy"` every deploy, `phase: "once"` once per database, recorded in a ledger; `db:migrate` runs first, `authz:sync-permissions` after), `createEncryption` (AES-256-GCM, rotatable keys), `randomCode`/`numericCode`/`randomToken`/`hashToken`/`safeEqual`, and `cleanText`/`safeUrl` with the `text()`/`url()` zod fields. `@tatara/db`: `commandLedger(url)` per driver; a Postgres reset also drops the `tatara` schema. New `@tatara/observability` and `observability` add-on: OpenTelemetry traces and metrics over OTLP/HTTP with auto-instrumentation, Hono request spans, trace ids on log lines, instrumented processes through `--import ./dist/apps/instrument.mjs`. Codemod 0.11.0 `deploy-ledger`.
- Updated dependencies [6170cca]
- Updated dependencies [315003d]
  - @tatara/http@0.1.2
  - @tatara/core@0.1.2
  - @tatara/db@0.2.2

## 0.3.0

### Minor Changes

- b0727b7: The app owns its auth. Generated apps keep auth in `src/modules/users` (built with `createAuthInstance`), compose HTTP in `src/apps/http.ts`, and with the admin add-on get a `staff` module with its own better-auth. Requests name their org (`requireOrg()`, `x-org-id`); a Keycloak token's `organization` claim decides which orgs its user may act in; authz has no default org, so single-tenant apps set `singleTenant`. `tatara upgrade` moves existing apps (codemod 0.10.0). The MySQL test reset deletes rows instead of truncating.

### Patch Changes

- Updated dependencies [b0727b7]
  - @tatara/auth@0.2.0
  - @tatara/db@0.2.1

## 0.2.0

### Minor Changes

- fd669b1: Generated apps are smaller:
  - tatara's own wiring tests no longer go into apps; the e2e matrix runs them.
  - `@tatara/authz` ships the Prisma and Drizzle stores (`prismaAuthzStore(db)`, `drizzleAuthzStore(db, tables)`).
  - The db, authz, email, storage and jobs commands and seeds come from their packages. Packages declare them in a `"tatara"` field, and `tatara sync` wires them into `src/generated`. An app's own command with the same name wins.
  
  `tatara upgrade` now bumps every `@tatara/*` dependency to this CLI's version and installs before syncing. The 0.9.0 codemods remove the copies that are no longer needed.

### Patch Changes

- Updated dependencies [fd669b1]
  - @tatara/db@0.2.0
