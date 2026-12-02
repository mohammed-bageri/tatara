---
"@tatara/jobs": minor
---

`enqueue(topic, data, { unique: { key, ttlMs } })` stores one job per topic and key while it waits or runs (and `ttlMs` after it succeeded) and returns the holder's id; `jobs.cancel(jobId)` removes a waiting job or aborts a running one without retrying it; a consumer's `timeoutMs` aborts `ctx.signal` and fails the attempt with `JobTimeoutError`. Unique keys and cancel work on the inline, Postgres and BullMQ drivers; Kafka throws `UnsupportedJobFeatureError`. Timeouts work on every driver.
