# @tatara/jobs

## 0.7.0

### Minor Changes

- 79bbb32: Require `croner@^11`. Schedules run in UTC, so its DST changes don't apply.

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.6.0

### Minor Changes

- 63f12a9: Trace context across enqueue → consumer: with `@opentelemetry/api` installed (an optional peer) and an SDK started, `enqueue` stores the W3C `traceparent` in the job's `meta`, and each delivery runs in a `job <topic>` consumer span of that trace. Records `tatara.job.enqueued` and `tatara.job.duration` (by topic and outcome). The Postgres driver adds a `meta` column to `tatara.jobs`.
- 63f12a9: `enqueue(topic, data, { unique: { key, ttlMs } })` stores one job per topic and key while it waits or runs (and `ttlMs` after it succeeded) and returns the holder's id; `jobs.cancel(jobId)` removes a waiting job or aborts a running one without retrying it; a consumer's `timeoutMs` aborts `ctx.signal` and fails the attempt with `JobTimeoutError`. Unique keys and cancel work on the inline, Postgres and BullMQ drivers; Kafka throws `UnsupportedJobFeatureError`. Timeouts work on every driver.

### Patch Changes

- 63f12a9: Generated database, cache and outbox pools close in the `close` shutdown phase, after servers and workers drain. Packages that use shutdown phases peer on `@tatara/core` ^0.2.3.
- 63f12a9: `@tatara/core` holds the shared primitives: `withTimeout` and `TimeoutError`, `sleep`, `backoff` (jittered exponential, or listed delays) and `retry`, and `createLock`/`Lock` (renewal, and an AbortSignal when the lock is lost). The cache's `lock`, jobs' `withLock` (now with `renew`) and new `redisLock`, the events relay and realtime timeouts, and the email, AI and job retries use them. Job and event retries add up to 20% jitter. `backoffDelay` from `@tatara/jobs` is deprecated. `@tatara/cache` and `@tatara/ai` now peer on `@tatara/core`.
- 63f12a9: Events on the Postgres jobs driver are no longer a double outbox. With the new `jobsExecutor` option (generated apps pass `inTransaction`), `emit` writes the `events.dispatch` job in the caller's transaction and stores the event as published, so the relay skips it; the relay writes jobs for other unpublished events in its own transaction. Each event is published exactly once. Other drivers are unchanged. Jobs: `JobDriver.transactional` (true on Postgres) and `jobs.enqueueMany(topic, payloads, options)`, one write for many jobs. Event stores: optional `insertPublishedEvents`, and `relayBatch` passes its transaction to `publish`.
- 63f12a9: Postgres driver: a send notifies (`pg_notify`, delivered on commit) and workers LISTEN on a connection of their own, so a job runs without waiting for the next poll. While listening, an idle worker sleeps until the next delayed job is due, at most `idlePollMs` (default 5 s); without a pool to listen on, with `listen: false`, or while the listener is down, it polls every `pollMs` (500 ms) as before. Dead jobs older than `deadRetentionMs` (default 30 days, `null` keeps them) are deleted hourly by the workers, in batches; `driver.purge()` runs it on demand. Completed jobs are still deleted when they finish.
- 63f12a9: Redis, BullMQ queue and Kafka producer connections close in the shutdown's close phase, after the worker and cron drained. The cron hook waits for runs in flight. A BullMQ job that keeps stalling goes to `onDeadLetter` and `<name>-dead` instead of only BullMQ's failed set (`bullmqDriver({ worker: { lockDuration, stalledInterval, maxStalledCount } })` tunes stall detection). The inline driver dead-letters a job whose consumer loader failed, instead of an unhandled rejection and a `drain()` that never resolves, and loads the consumers again on the next send.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.5.3

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.
- Updated dependencies [9b9ac7f]
  - @tatara/core@0.2.1

## 0.5.2

### Patch Changes

- Updated dependencies [1882c35]
  - @tatara/core@0.2.0

## 0.5.1

### Patch Changes

- 5347a87: Schedules take an optional `description`, like consumers.

## 0.5.0

### Minor Changes

- bf19561: A job carries the id of the request that enqueued it: `enqueue(topic, data, { requestId })`, `ctx.requestId` in the consumer, and on the job's log lines. The Postgres driver adds a nullable `request_id` column to its table.

## 0.4.0

### Minor Changes

- 9f720bd: `cache.lock(key, ttlMs, fn, { renew: true })` extends the lock every `ttlMs / 2` while `fn` runs, so long work keeps it and a crashed holder's lock still expires. Stores implement `extendIfEquals(key, value, ttlMs)` (redis, postgres and memory do); a custom `CacheStore` must add it.
  
  Schedules no longer overlap themselves across processes: when the schedule lock can hold (`lock`, as `cache` does), a run holds a renewed `schedule:<name>:running` lock, and a tick that finds the previous run still going is skipped and logged. Ticks are still claimed once each, as before.

## 0.3.1

### Patch Changes

- c0671ca: Reject duplicate consumers per topic and executor with non-Postgres drivers

## 0.3.0

### Minor Changes

- 3fac4cc: Jobs v2: one job envelope (`id, topic, data, orgId, attempt, maxAttempts`) over drivers — `inline` (tests), `postgres` (`tatara.jobs`, SKIP LOCKED; a transactional outbox with `{ executor }`), `bullmq` (default) and `kafka` (kafkajs; delayed and dead topics). Retries double from `backoffMs`; `onDeadLetter` runs once, after the last attempt; a payload that doesn't validate is dead at once. `createJobs<TopicsOf<typeof consumers>>` types `enqueue`. Schedules lock through any `lock()` (the cache), get `forEachOrg`, and can be started from outside: `schedule:run` and `triggerSchedule` for an HTTP trigger. Generated apps pick `JOBS_DRIVER`, bring the cache add-on with jobs, and mount `POST /internal/schedules/:name` when `SCHEDULE_TRIGGER_SECRET` is set. Codemod 0.11.0 `jobs-drivers`.

### Patch Changes

- Updated dependencies [315003d]
  - @tatara/core@0.1.2

## 0.2.0

### Minor Changes

- fd669b1: Generated apps are smaller:
  - tatara's own wiring tests no longer go into apps; the e2e matrix runs them.
  - `@tatara/authz` ships the Prisma and Drizzle stores (`prismaAuthzStore(db)`, `drizzleAuthzStore(db, tables)`).
  - The db, authz, email, storage and jobs commands and seeds come from their packages. Packages declare them in a `"tatara"` field, and `tatara sync` wires them into `src/generated`. An app's own command with the same name wins.
  
  `tatara upgrade` now bumps every `@tatara/*` dependency to this CLI's version and installs before syncing. The 0.9.0 codemods remove the copies that are no longer needed.
