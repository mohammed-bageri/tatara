---
"@tatara/jobs": patch
---

Postgres driver: a send notifies (`pg_notify`, delivered on commit) and workers LISTEN on a connection of their own, so a job runs without waiting for the next poll. While listening, an idle worker sleeps until the next delayed job is due, at most `idlePollMs` (default 5 s); without a pool to listen on, with `listen: false`, or while the listener is down, it polls every `pollMs` (500 ms) as before. Dead jobs older than `deadRetentionMs` (default 30 days, `null` keeps them) are deleted hourly by the workers, in batches; `driver.purge()` runs it on demand. Completed jobs are still deleted when they finish.
