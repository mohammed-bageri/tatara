# @tatara/audit

## 0.1.0

### Minor Changes

- 63f12a9: Add `@tatara/audit`: an org-scoped, append-only log. `audit(tx, entry)` writes inside the caller's transaction (or on its own without one); actions are declared per module with `defineAuditActions` and an action outside the catalog throws; the actor comes from the request's principal (user or service) or is the system. `list(orgId, { actorId, actorKind, actions: ["projects.*"], targetKind, targetId, from, to, cursor, limit })` pages newest first; `purge()` and the `audit:purge` command apply `retentionDays` (365). A `dedupeKey` the org already has is dropped. Drizzle (Postgres, MySQL) and Prisma stores, a memory store for tests, and `auditRoutes(audit, { guard })` (`GET /`, `GET /actions`). `@tatara/authz` gains `onAudit`, called after each change is written to its own log; `fromAuthzChange` and `authzAuditActions` map those changes into the audit log.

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
  - @tatara/auth@0.8.0
  - @tatara/http@0.9.0
  - @tatara/core@0.2.3
  - @tatara/db@0.5.0
