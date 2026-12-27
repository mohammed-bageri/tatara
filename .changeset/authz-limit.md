---
"@tatara/auth": minor
"@tatara/authz": minor
---

`Principal.limit`: permissions a credential may use at most. Access is what the caller's roles allow and the limit allows, so a connected app never gets more than its person has. `scopes` (API keys) work as before. `requireRole` refuses a limited credential, because its limit names permissions and not roles.
