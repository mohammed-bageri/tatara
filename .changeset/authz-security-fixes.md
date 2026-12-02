---
"@tatara/authz": minor
---

Security and performance improvements for authorization:

**Breaking Changes:**
- Authorization routes now require dedicated permissions instead of generic `member:update`:
  - `member:assign-roles` - for assigning/revoking roles (POST/DELETE /members/{userId}/roles)
  - `member:grant` - for granting/denying permission overlays (POST/DELETE /members/{userId}/overlays)
- Apps using the built-in `admin` role will automatically have these permissions if they import `authzPermissions` from `@tatara/authz`. Existing custom roles will need to be updated to include these new permissions.

**Security Fixes:**
- Fixed cache race condition where revoking a role between permission check and cache write could cache stale pre-revoke permissions
- Added transaction wrapping for Drizzle `createRole` and `updateRole` to prevent partial writes
- Added `refuseUnfitHolder` check to `assignRole` to validate role holders (consistent with `setMemberRoles` and `addOverlay`)
- Privilege escalation prevention: role assignment and permission grants now require dedicated permissions, not just `member:update`

**Other Changes:**
- Re-use `OrgRequiredError` from `@tatara/auth` instead of duplicating it (backward compatible via re-export)
- Added cursor/limit pagination parameters to `/authorization/audit` route
- Updated README with documentation of all authorization permissions

**Performance Notes:**
- Cache version checks use 4 parallel gets per check; reducing to a single round trip would require adding batch get (mget) support to `@tatara/cache`
- `addRolesToMembers` calls store once per user; batching would require adding batch methods to `AuthzStore` interface
