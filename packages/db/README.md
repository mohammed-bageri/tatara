# @tatara/db

Part of [tatara](https://github.com/mohammed-bageri/tatara). Ids, seeds, database error
helpers, migration status, per-driver admin, `explain` and a REPL.

| Import | What |
|---|---|
| `@tatara/db` | `newId`, `defineSeed`, `withNamedLock`, error helpers, `drizzleMigrationStatus` |
| `@tatara/db/postgres` · `/mariadb` · `/mysql2` | `ensureDatabase`, `dropAllTables`, `truncateAllTables`; `explain`, `explainText` (Postgres) |
| `@tatara/db/prisma` · `/drizzle-postgres` · `/drizzle-mysql` | `migrateDatabase`; `appliedMigrations`, `migrationStatus` (Drizzle) |
| `@tatara/db/commands` | `dbCommands`: `db:migrate`, `db:reset`, `db:seed`, `db:migration-status` |
| `@tatara/db/tinker` | `tinkerCommand`, `startTinker`, `loadServices`, `drizzleOperators` |

## Errors

```ts
import { isUniqueViolation, likePattern, redactDbQueryErrors, retryOnceOnTxConflict } from "@tatara/db";

if (isUniqueViolation(err, "users_email_unique")) throw new ConflictError("Email taken");
await retryOnceOnTxConflict(() => db.transaction(...)); // deadlock / serialization failure
db.select().from(users).where(ilike(users.name, likePattern(search)));
pino({ serializers: { err: (e) => pino.stdSerializers.err(redactDbQueryErrors(e) as Error) } });
```

`extractDbError` reads Postgres SQLSTATEs, MySQL `code`/`errno` (key name from the message) and
Prisma `P2002`'s `meta.target`, on the error or down its `cause` chain. `redactDbQueryErrors`
replaces Drizzle query errors (SQL params in the message) with a sanitised view, and drops
Postgres `detail`/`where` and the MySQL drivers' `sql`. A MySQL message itself (`Duplicate entry
'…'`) still quotes the value.

## Named locks

```ts
import { NamedLockTimeoutError, withNamedLock } from "@tatara/db";

// one booker per account across every process; others wait up to 10 minutes
await withNamedLock(db, accounts.map((a) => `booking:${a}`), async ({ signal }) => {
	await bookAccounts(db, accounts, { signal });
}, { timeoutMs: 600_000, signal: request.signal });
```

`db` is the app's client: a `pg` Pool, a mysql2 or mariadb pool, a Drizzle client over one of them,
or a Prisma client (Postgres or MySQL). Pass the client, not a transaction: the lock sits on a
connection of its own, so the work inside uses `db` and opens transactions as usual.

- Names are taken in sorted order, so callers asking for overlapping sets can't deadlock.
  `timeoutMs` bounds the wait for all of them; past it the call rejects with
  `NamedLockTimeoutError` (`lock`, `timeoutMs`). `timeoutMs: 0` takes them only if free now.
- `signal` stops the wait (rejects with its reason) and is forwarded to the work as `ctx.signal`,
  which also aborts if the lock's connection dies. The call then rejects with
  `NamedLockLostError`: the work did not hold the lock throughout.
- Postgres: session `pg_advisory_lock(hashtextextended(name, 0))` with `lock_timeout` (the same
  keys as `pg_advisory_lock(hashtextextended(…))` elsewhere). MySQL: `GET_LOCK`, whose wait is
  whole seconds (rounded up); names over 64 characters are hashed.
- Prisma has no way to hold a pooled connection, so the lock lives in an interactive transaction
  (`pg_advisory_xact_lock` on Postgres) kept open around the work: count one pool connection per
  waiting or held lock. The dialect comes from `select version()` once, or `{ dialect }`.

## Migration status and tinker

```ts
// src/core/db/migrate.ts in a Drizzle app; `tatara sync` passes migrationStatus to dbCommands
// when this file exports it, which adds db:migration-status
export { migrateDatabase, migrationStatus } from "@tatara/db/drizzle-postgres";
```

```ts
import { tinkerCommand, loadServices, drizzleOperators } from "@tatara/db/tinker";
import * as orm from "drizzle-orm";

export default tinkerCommand({
	context: async () => ({ db, ...schema, ...drizzleOperators(orm), services: await loadServices() }),
	prompt: "app> ",
	onExit: () => closeDatabase(),
});
```

`explain(pool, query, { analyze })` takes any Drizzle query or `sql` object; `analyze` runs the
statement, so it writes on INSERT/UPDATE/DELETE.
