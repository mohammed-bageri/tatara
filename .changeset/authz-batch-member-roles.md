---
"@tatara/authz": patch
---

`addRolesToMembers` reads and writes every member in one step each through new optional `AuthzStore` methods (`memberRoleIds`, `addMemberRoles`, `writeAudits`), implemented by the memory, Drizzle and Prisma stores: 100 members take 4 store calls instead of 701. A store without them goes member by member as before, and a failed batch write falls back to it so each failing member is skipped with its reason.
