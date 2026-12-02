---
"@tatara/authz": minor
---

Breaking: assigning roles needs `member:assign-roles` and granting/denying overlays needs `member:grant` (was `member:update`). The built-in `admin` role gets both; app-defined built-in roles that should hand out access must add them.

Fixes: a revoke racing a permission read could be cached for the cache TTL; Drizzle `createRole`/`updateRole` now run in a transaction; `assignRole` refuses users the app says cannot hold roles. `/authorization/audit` takes `cursor` and `limit`. `OrgRequiredError` is the one from `@tatara/auth`.
