---
"@tatara/events": patch
"@tatara/jobs": patch
"@tatara/cli": patch
---

Events on the Postgres jobs driver are no longer a double outbox. With the new `jobsExecutor` option (generated apps pass `inTransaction`), `emit` writes the `events.dispatch` job in the caller's transaction and stores the event as published, so the relay skips it; the relay writes jobs for other unpublished events in its own transaction. Each event is published exactly once. Other drivers are unchanged. Jobs: `JobDriver.transactional` (true on Postgres) and `jobs.enqueueMany(topic, payloads, options)`, one write for many jobs. Event stores: optional `insertPublishedEvents`, and `relayBatch` passes its transaction to `publish`.
