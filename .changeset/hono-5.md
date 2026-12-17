---
"@tatara/http": minor
"@tatara/auth": minor
"@tatara/authz": minor
"@tatara/audit": minor
"@tatara/entitlements": minor
"@tatara/i18n": minor
"@tatara/notifications": minor
---

Require Hono 5 (`hono@^5`). In app code, `c.req.json()` now returns `unknown` and `c.req.query()` values may be `undefined`; signed cookies issued under Hono 4 no longer verify. See Hono's migration guide.
