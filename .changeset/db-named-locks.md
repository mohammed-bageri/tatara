---
"@tatara/db": minor
---

`withNamedLock(db, names, fn, { timeoutMs, signal })`: named locks across processes on Postgres (advisory locks with `lock_timeout`) and MySQL (`GET_LOCK`), for `pg` and mysql2/mariadb pools, Drizzle and Prisma clients. Rejects with `NamedLockTimeoutError` when the wait runs out, and with `NamedLockLostError` when the lock's connection dies mid-work.
