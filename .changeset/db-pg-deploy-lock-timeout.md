---
"@tatara/db": patch
---

The Postgres command ledger's deploy lock waits at most 10 minutes (`commandLedger(url, { lockTimeoutMs })`), as on MySQL, then fails with "another deploy is still running" instead of waiting forever.
