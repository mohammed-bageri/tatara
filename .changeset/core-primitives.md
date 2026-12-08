---
"@tatara/core": patch
"@tatara/cache": patch
"@tatara/jobs": patch
"@tatara/events": patch
"@tatara/realtime": patch
"@tatara/email": patch
"@tatara/ai": patch
---

`@tatara/core` holds the shared primitives: `withTimeout` and `TimeoutError`, `sleep`, `backoff` (jittered exponential, or listed delays) and `retry`, and `createLock`/`Lock` (renewal, and an AbortSignal when the lock is lost). The cache's `lock`, jobs' `withLock` (now with `renew`) and new `redisLock`, the events relay and realtime timeouts, and the email, AI and job retries use them. Job and event retries add up to 20% jitter. `backoffDelay` from `@tatara/jobs` is deprecated. `@tatara/cache` and `@tatara/ai` now peer on `@tatara/core`.
