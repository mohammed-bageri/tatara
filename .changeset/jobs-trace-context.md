---
"@tatara/jobs": minor
---

Trace context across enqueue → consumer: with `@opentelemetry/api` installed (an optional peer) and an SDK started, `enqueue` stores the W3C `traceparent` in the job's `meta`, and each delivery runs in a `job <topic>` consumer span of that trace. Records `tatara.job.enqueued` and `tatara.job.duration` (by topic and outcome). The Postgres driver adds a `meta` column to `tatara.jobs`.
