---
"@tatara/auth": minor
"@tatara/authz": minor
---

API keys: `createApiKeys({ store })` issues `tk_<id>_<secret>` keys (only a hash stored), org-bound, with scopes, expiry, revoke and throttled `lastUsedAt`; `resolver` reads `x-api-key` or a `Bearer tk_…` and yields a `kind: "service"` principal. `apiKeyRoutes(keys, { read, manage, orgOf, refusedScopes })` lists, creates and revokes. `Principal.scopes`: authz grants a principal with scopes exactly those (scoped actions at `org` unless named) and nothing from roles or overlays; `authz.refusedScopes(principal, scopes, except)` says which a creator may not hand out.
