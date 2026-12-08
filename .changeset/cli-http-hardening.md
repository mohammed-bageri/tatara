---
"@tatara/cli": minor
---

Generated apps: `TRUSTED_PROXY_HEADER` and `ORIGIN_SECRET` (optional) wired into `createApp({ trustProxy })` and `requireOriginSecret`; `src/core/http/redact.ts` hides secret path parameters (password reset, unsubscribe tokens) from logs and traces; `idempotent()` in `#core/http/idempotency` with the cache. New `api-keys` add-on (needs authz): `api_keys` table (Drizzle, Prisma), `/api/api-keys` routes behind `api_key:read`/`api_key:manage`. better-auth `accounts` are unique on (providerId, accountId) and `members` on (organizationId, userId). `tatara upgrade` adds these to unchanged files and lists the rest, with the migration and a duplicate clean-up.
