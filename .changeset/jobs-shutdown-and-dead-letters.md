---
"@tatara/jobs": patch
---

Redis, BullMQ queue and Kafka producer connections close in the shutdown's close phase, after the worker and cron drained. The cron hook waits for runs in flight. A BullMQ job that keeps stalling goes to `onDeadLetter` and `<name>-dead` instead of only BullMQ's failed set (`bullmqDriver({ worker: { lockDuration, stalledInterval, maxStalledCount } })` tunes stall detection). The inline driver dead-letters a job whose consumer loader failed, instead of an unhandled rejection and a `drain()` that never resolves, and loads the consumers again on the next send.
