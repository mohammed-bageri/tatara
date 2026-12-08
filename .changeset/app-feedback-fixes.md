---
"@tatara/keycloak": minor
"@tatara/cli": minor
"@tatara/ai": minor
"@tatara/cache": minor
"@tatara/http": minor
"@tatara/storage": patch
"@tatara/testing": patch
"@tatara/email": patch
"@tatara/notifications": patch
---

- keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
- cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
- ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
- storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
- testing: `cleanDatabase` also restarts used sequences of empty tables.
- email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
- cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.
