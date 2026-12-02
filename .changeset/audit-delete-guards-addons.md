---
"@tatara/cli": minor
---

Add the `audit` and `delete-guards` add-ons. `audit` writes the table (Drizzle Postgres/MySQL, Prisma), `src/core/audit` with `audit` and `auditLog`, an `auditActions` tatara.json registry (`<module>/audit/index.ts`) and, with authz, `GET /api/audit` behind `audit_log:read` and authz's changes copied into the log. `delete-guards` adds `src/core/delete-guards` (`assertDeletable`, `defineDeleteGuard`), a `deleteGuards` registry (`<module>/delete-guards/*.ts`), the `tatara make delete-guard <resource> --module <module>` generator, and resources made with `tatara make resource` check the guards before deleting. e2e scenarios `dz-pg-audit` and `pr-my-audit`.
