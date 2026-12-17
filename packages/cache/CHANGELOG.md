# @tatara/cache

## 0.3.1

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.3.0

### Minor Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.
- 63f12a9: Tag-based invalidation: `set(key, value, { tags })`, `wrap(key, ttl, fn, { tags })` and `invalidateTags(tags)` on every store. A tag invalidated while `wrap` loads (in any process) keeps the result out of the cache.

### Patch Changes

- 63f12a9: `cache.getMany(keys)` reads many keys in one round trip (Redis `MGET`, one Postgres query); a `CacheStore` without the new optional `getMany` falls back to one `get` per key. With a shared cache, an authz check now reads its four version counters and the cached permission set in one `getMany` instead of 4–5 commands over two round trips (`pnpm bench:authz`: about 200–330 → 80–90 µs per check on a local Redis). Cached sets move to `authz:p2:` keys; old entries expire on their own.
- 63f12a9: Concurrent `wrap` calls for a key in one process share one lookup and one computation; each joined call gets its own copy. A `set`, `take`, `del` or `delPrefix` of the key while the computation runs keeps its result out of the cache, and later calls compute afresh. `lock` hands `fn` an `AbortSignal` that aborts when a renewal finds the lock lost (expired and taken by another holder).
- 63f12a9: `@tatara/core` holds the shared primitives: `withTimeout` and `TimeoutError`, `sleep`, `backoff` (jittered exponential, or listed delays) and `retry`, and `createLock`/`Lock` (renewal, and an AbortSignal when the lock is lost). The cache's `lock`, jobs' `withLock` (now with `renew`) and new `redisLock`, the events relay and realtime timeouts, and the email, AI and job retries use them. Job and event retries add up to 20% jitter. `backoffDelay` from `@tatara/jobs` is deprecated. `@tatara/cache` and `@tatara/ai` now peer on `@tatara/core`.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.2.1

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.

## 0.2.0

### Minor Changes

- 9f720bd: `cache.lock(key, ttlMs, fn, { renew: true })` extends the lock every `ttlMs / 2` while `fn` runs, so long work keeps it and a crashed holder's lock still expires. Stores implement `extendIfEquals(key, value, ttlMs)` (redis, postgres and memory do); a custom `CacheStore` must add it.
  
  Schedules no longer overlap themselves across processes: when the schedule lock can hold (`lock`, as `cache` does), a run holds a renewed `schedule:<name>:running` lock, and a tick that finds the previous run still going is skipped and logged. Ticks are still claimed once each, as before.

## 0.1.0

### Minor Changes

- b9fca8f: `@tatara/cache`: one cache contract (`get/set/del/delPrefix/add/take/increment/wrap/lock`, `orgKey`/`userKey`) with memory, Redis and Postgres (unlogged table in its own schema) drivers. New `cache` add-on: `cache` from `#core/cache/index`, picked with `CACHE_DRIVER` (Redis by default, memory in tests).
