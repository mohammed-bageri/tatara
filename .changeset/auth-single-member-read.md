---
"@tatara/auth": patch
---

`requireOrg()` reuses the member row the session principal already read for its active org, so an org-scoped request reads `member` once instead of twice.
