# @tatara/audit

Who did what in an organisation: an append-only log that modules write inside their own
transaction. Part of [tatara](https://github.com/mohammed-bageri/tatara); `tatara add audit` wires it.

```ts
// src/modules/projects/audit/index.ts (listed by `tatara sync` through tatara.json `registries`)
export default defineAuditActions({ "projects.deleted": { label: "Project deleted", target: "project" } });

// in a service, inside the delete's transaction
await audit(tx, {
	orgId,
	actor: principal, // a Principal, { kind, id }, or null for the system
	action: "projects.deleted",
	target: { kind: "project", id },
	summary: { en: "Deleted the project", ar: "حذف المشروع" },
});
```

- `createAudit({ store, catalog, singleTenant?, retentionDays? })`: `audit(executor?, entry)`,
  `list(orgId, { actorId, actorKind, actions: ["projects.*"], targetKind, targetId, from, to, cursor, limit })`,
  `purge({ before? })` (default: older than `retentionDays`, 365; the `audit:purge` command runs it).
- An action outside the catalog throws; an entry with a `dedupeKey` the org already has is dropped.
- Stores: `drizzleAuditStore(db, tables)` (`/drizzle`, Postgres and MySQL), `prismaAuditStore(db)`
  (`/prisma`), `memoryAuditStore()` (`/testing`).
- `auditRoutes(audit, { guard })`: `GET /` (cursor paged, filtered) and `GET /actions`, behind a guard
  you pass, e.g. authz's `requirePermission("audit_log:read")`.
- With `@tatara/authz`: `createAuthz({ onAudit: (c) => audit(fromAuthzChange(c)) })` copies every
  authorization change into the log (`authzAuditActions` is their catalog); authz keeps its own log too.
