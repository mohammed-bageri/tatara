# @tatara/events

## 0.5.1

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.5.0

### Minor Changes

- 63f12a9: With `@opentelemetry/api` installed (an optional peer), each subscriber delivery runs in an `event <name> <subscriber>` span. Dispatched through `@tatara/jobs`, it joins the trace the event was emitted in.

### Patch Changes

- 63f12a9: `@tatara/core` holds the shared primitives: `withTimeout` and `TimeoutError`, `sleep`, `backoff` (jittered exponential, or listed delays) and `retry`, and `createLock`/`Lock` (renewal, and an AbortSignal when the lock is lost). The cache's `lock`, jobs' `withLock` (now with `renew`) and new `redisLock`, the events relay and realtime timeouts, and the email, AI and job retries use them. Job and event retries add up to 20% jitter. `backoffDelay` from `@tatara/jobs` is deprecated. `@tatara/cache` and `@tatara/ai` now peer on `@tatara/core`.
- 63f12a9: Events on the Postgres jobs driver are no longer a double outbox. With the new `jobsExecutor` option (generated apps pass `inTransaction`), `emit` writes the `events.dispatch` job in the caller's transaction and stores the event as published, so the relay skips it; the relay writes jobs for other unpublished events in its own transaction. Each event is published exactly once. Other drivers are unchanged. Jobs: `JobDriver.transactional` (true on Postgres) and `jobs.enqueueMany(topic, payloads, options)`, one write for many jobs. Event stores: optional `insertPublishedEvents`, and `relayBatch` passes its transaction to `publish`.
- 63f12a9: A running delivery's claim is renewed while its subscriber runs (`EventStore.renewDelivery`, implemented by the Drizzle and memory stores), so a handler slower than `staleClaimMs` is no longer retried while it still runs. Without jobs, the relay dispatches after its transaction commits instead of running subscribers inside it. The retry sweep no longer looks for `pending` deliveries, which nothing creates.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.4.0

### Minor Changes

- 532ba08: Add optional `eventNamePattern` parameter to `createEvents(options)` to enforce custom event naming conventions (RegExp or validator function).

## 0.3.0

### Minor Changes

- cbe1757: Event definitions take an optional `label` (how a UI names the event). `isBlockedResponse(error)` from @tatara/ai tells a safety refusal from a failed request. `clientIp(c, { trustedHeader })` reads the address the app's own proxy sets (x-real-ip, cf-connecting-ip). More tests for the database error helpers.

## 0.2.0

### Minor Changes

- a87e93e: Core holds no tables: new apps keep authz and events in src/modules/authz and src/modules/events, and `tatara upgrade` moves existing apps there (0.20 codemod). `tatara check` lets a module import another module's tables (db/) as well as its services. `createI18n({ searchNamespaces: true })` finds a key without a namespace inside every namespace, so modules own their error strings. `tatara new --help` lists every add-on.

## 0.1.2

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.
- Updated dependencies [9b9ac7f]
  - @tatara/core@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [1882c35]
  - @tatara/core@0.2.0

## 0.1.0

### Minor Changes

- ec0bab8: `@tatara/events`: a transactional domain-event outbox. `defineEvent` / `defineSubscriber`, `createEvents({ store, transaction, events, subscribers, jobs, logger })` with `emit` / `emitMany` in the caller's transaction, `transaction` (publishes right after commit), `afterCommit`, the relay (lock, publish to the `events.dispatch` job, mark), per-subscriber deliveries with retries and dead letters, the reconcile sweep, prune, and their consumer and schedules. An `EventStore` the app implements over its tables, with a Drizzle Postgres store (`@tatara/events/drizzle`) and a memory store; `events:relay`, `events:retry` and `events:requeue-dead` commands. New `events` add-on (Postgres + Drizzle; brings jobs and the cache): `tatara sync` lists `events/*.ts` and `event-subscribers/*.ts` into `src/generated/events.ts` (with `EventPayloads`) and `src/generated/subscribers.ts`.
