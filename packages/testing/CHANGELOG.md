# @tatara/testing

## 0.2.3

### Patch Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.

## 0.2.2

### Patch Changes

- 7ab6594: `client(app).delete(path, { body })` now supports request bodies. `RequestOptions` gains `body?: unknown`, used by `delete` and ignored by `get`.

## 0.2.1

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.

## 0.2.0

### Minor Changes

- c9627ee: `prepareTestDatabases({ migrate, seed?, fingerprint? })` builds a Postgres template database once and copies it per worker, rebuilding it only when the fingerprint changes (`fingerprintFiles`). Adds `cleanDatabase` (deletes only dirty tables, FK triggers off), per-worker Redis dbs (`workerRedisDb`, `workerRedisUrl`, `flushWorkerRedis`, refusing db 0), `separator` for worker database names, and `jsonOk` / `jsonPaginated` / `jsonErr` for `@tatara/http` bodies. Postgres apps' test setup now uses the template.
  
  `cleanDatabase({ roots })` cleans only the given tables and every table referencing them.

## 0.1.1

### Patch Changes

- b9ff8c7: `tatara eject <package> [--with-dependents]` copies a package's source into `src/ejected/<name>` and points the app's imports at it. After that, `tatara upgrade`, `sync` and the generators use the app's copy. Library packages now ship their `src` (without tests), so they can be ejected.
