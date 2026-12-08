# tatara refinement plan (2026-12-02)

Sources: code review of every package and the CLI, plus feedback mined from sana-backend (CLI 0.23,
drizzle, 14 packages), ejari-mizan-backend (0.24, prisma + keycloak + temporal) and meemain-backend
(stuck on 0.15.2). Items marked ✔ were re-checked against the source; the rest come from a read-only
review and need a failing test before fixing.

Each fix ships with a regression test; template changes also run `pnpm e2e --only <scenario>`.

## 1. Bugs

### P0 — security / data correctness

| # | Where | Problem | Fix |
|---|---|---|---|
| 1 ✔ | `authz/src/cache.ts:151` | `set()` re-reads the version counters, so a revoke landing between the store read and `set()` caches the pre-revoke permissions under the post-revoke key (≤30 s, all replicas) | `get()` returns the version it read; `set()` writes under that version |
| 2 ✔ | `authz/src/drizzle.ts:171-199` | `createRole`/`updateRole` delete + insert grants outside a transaction (Prisma store uses `$transaction`) | wrap in `db.transaction` |
| 3 ✔ | `authz/src/authz.ts:373` | `assignRole` (`POST /members/{userId}/roles`) skips `refuseUnfitHolder`; any `member:update` holder can seed roles for arbitrary user ids | call `refuseUnfitHolder` |
| 4 | `authz/src/authz.ts` assignRole + overlays | no check that the actor holds what they grant → `member:update` can self-assign admin | **decision needed**: "can't grant what you don't hold" vs. separate `role:assign` permission |
| 5 ✔ | `email/src/queue.ts:300-365` | bookkeeping (`store.update`/`store.log`) after a successful `mailer.send` is in the same `try`; a DB error re-queues an email that was already sent | try only around `send`; log bookkeeping failures without rescheduling |
| 6 | `email/src/queue.ts:413-423` | one lease for a batch of 50 sent serially; a slow batch outlives `leaseMs` and another worker double-sends | renew lease / smaller batches; conditional update on `claimedUntil` |
| 7 ✔ | `cli/src/features/addons.ts:702` | notification email goes straight to the mailer, bypassing suppression, send log, List-Unsubscribe and idempotency key | route through the email queue |

### P0 — shutdown / reliability

| # | Where | Problem | Fix |
|---|---|---|---|
| 8 ✔ | `core/src/lifecycle.ts:54` + lazy `onShutdown` in `jobs/src/redis.ts:12`, `bullmq.ts:26`, `kafka.ts:51`, `temporal/src/client.ts:88` | hooks run LIFO, and connection hooks register on first use (after the HTTP hook), so Redis/Kafka/Temporal close before in-flight requests drain | shutdown phases (`drain` → `close`) instead of registration order |
| 9 ✔ | `jobs/src/schedules.ts:98` | cron hook only stops timers; running schedules lose Redis/DB mid-run | track and await in-flight runs |
| 10 | `core/src/lifecycle.ts:68` | `handleSignals` adds a listener per call; a second server makes SIGTERM exit with no hooks | register once, share the shutdown promise |
| 11 | `core` readiness | `/ready` stays 200 during shutdown; no per-check or per-hook timeouts | 503 once shutting down; bound checks and hooks |
| 12 | `events/src/events.ts:159`, `drizzle.ts:115` | `running` deliveries go stale after 5 min with no renewal → slow handler runs twice concurrently | heartbeat `claimedAt` or handler timeout < `staleClaimMs` |
| 13 | `jobs/src/bullmq.ts:208` | `attempts: 1` → repeatedly stalled jobs never reach `onDeadLetter` | route stalled-failed to the dead letter |

### P0 — CLI upgrade (this is why meemain is stuck)

| # | Where | Problem | Fix |
|---|---|---|---|
| 14 ✔ | `cli/src/project/hashes.ts:7` | only `src/core`, `src/apps`, test helpers are tracked, but codemods ask `isUnchanged` about `.env.example`, `.env.test`, `src/modules/**` → always "customised", never regenerated | track the paths codemods query (+ `prisma/**`); test with the real `createBaseline` |
| 15 ✔ | `cli/src/commands/upgrade.ts:118` | `bumpPackages` runs even when a codemod is blocked → packages ahead of the code | bump only to what `reached` shipped |
| 16 | `upgrade/baseline.ts:181` | baseline renders every release serially via `npx`; offline crashes the upgrade | try `generated.cli` first, parallelise, treat network failure as "changed" |
| 17 | `engine/generate.ts:308`, `schema/` | `$schema` is an unversioned `main` URL; apps carry three different URLs (one 404s) | ship schema in `@tatara/cli`, version the URL, codemod rewrites it |

### P1 — confirmed via app feedback

- ✔ `keycloak/src/verifier.ts:41`: JWKS URL always derived from the public issuer; in-cluster apps
  can't reach it (ejari adds `KEYCLOAK_JWKS_URL` + `useKeys`). Add a `jwksUrl` option.
- ✔ `templates/features/base/files/Dockerfile`: `node:24-alpine`; Temporal's native bridge needs glibc
  (ejari switched to Debian). Use `node:24-slim` at least with temporal.
- Generated db client has no awaited per-connection hook (sana hit a race using `pool.on("connect")`
  for `SET jit=off`). Expose `onConnect` in the template.
- Generated env schema doesn't require `GCS_BUCKET` when `STORAGE_DRIVER=gcs` (ejari).

### P1 — medium

- `i18n/src/index.ts:165` `t()`/`pick()` skip `resolveLanguage` (`ar-SA` → English; `en_US` + count throws).
- `email/src/queue.ts:270` any suppression (incl. "unsubscribed") cancels transactional mail like password reset.
- `notifications/src/notifier.ts:195` validates `input.data` but queues the raw value (Dates break on retry).
- `ai`: SDK default retries stacked on client retries; usage/cost lost when `generateJson` fails;
  `finishReason` not exposed; `embed` has no usage, no batching, missing pricing, `[]` on missing vector.
- `events.ts:265` relay without jobs runs subscribers inside its transaction (pool exhaustion).
- `cache.ts:83` `wrap` has no stampede protection.
- CLI: CRLF changes every hash; Biome via `.bin/biome` fails on Windows; prerelease versions give
  NaN in `compareVersions`; dry-run codemods don't see earlier codemods' edits.

### P2 — low

`OrgRequiredError` defined twice; audit route has no cursor/limit; `Retry-After` is the full window;
keycloak `kind: "service"` from username prefix; keycloak first-sync race; `layout.ts` unescaped
`primaryColor`; `storage publicUrl` doesn't encode keys; cached `ensureBucket` failure; `testing/clean.ts`
sequence reset + releasing broken clients; realtime caches a failed emitter import; postgres advisory
lock with no timeout; unhandled rejection in `jobs/inline.ts:283`; Mailgun/Twilio/FCM fetch without
timeouts; relative-import blind spot in `context.ts:138`.

## 2. Optimisation

- **authz hot path**: 5 cache round trips per check (`cache.ts:93`) → one `mget` or one version key;
  N+1 in `addRolesToMembers` (`authz.ts:534`).
- **One set of primitives**: lock (`jobs/redis.withLock` vs `cache.lock`), `withTimeout` (events,
  realtime), retry/backoff (events, jobs, email, ai), `buildConsumerMap` (duplicated in jobs). Put them
  in `@tatara/core` and delete the copies.
- **events + Postgres jobs = double outbox**: pass the relay transaction to `enqueue` as executor →
  exactly-once publish, relay skippable.
- **jobs Postgres driver**: LISTEN/NOTIFY instead of 500 ms polling; purge old dead jobs.
- **Language resolution** exists three times (email, notifications, i18n) → i18n owns it.
- **Shrink templates**: move copied code into packages, e.g. the 179-line notifications routes →
  router factory in `@tatara/notifications`. Every line moved is a line upgrade no longer merges.
- **Upgrade speed**: baseline rendering (see #16). `Storage.list()` → async iterator.

## 3. New modules and additions

Ranked by evidence from the apps (an app already built it) and breadth.

| Addition | Evidence | Where |
|---|---|---|
| Named/advisory locks with timeout | ejari `src/core/db/named-lock.ts` | `@tatara/db` |
| Job idempotency/unique keys, cancel, handler timeouts | review gap | `@tatara/jobs` |
| Outbound HTTP client (timeouts, retry, error mapping, token provider) | ejari: 3 hand-written clients (~680 LOC) | new `@tatara/http-client` |
| Idempotency-Key middleware, API keys, ETag | review gap | `@tatara/http` / `@tatara/auth` |
| Trusted-proxy / origin-secret middleware, client IP | meemain `src/core/http/origin.ts` | `@tatara/http` |
| Notification categories + per-user preferences, digests | sana `src/modules/notifications` (~2.7k LOC) | `@tatara/notifications` |
| Entitlements / feature gating (`requireModule`, `enforceLimit`) | sana `src/modules/billing/services` | new `@tatara/entitlements` (plans/billing stay in the app) |
| Delete guards registry | sana `src/modules/deletion` | generator + small package or `@tatara/db` |
| AI: streaming, tool calling, JSON-schema output, abort/timeouts | review gap | `@tatara/ai` |
| Storage: multipart, size-limited presigned POST, streaming | review gap | `@tatara/storage` |
| Realtime presence + replay on reconnect | review gap | `@tatara/realtime` |
| Cache tag invalidation | review gap | `@tatara/cache` |
| Observability: metrics helpers, trace context across `enqueue` | review gap | `@tatara/observability` |
| CLI: `tatara status` (which tracked files diverge), `tatara remove <addon>`, print `kept` diffs | review gap | CLI |

From hackathon (`sana-devteam/hackathon` apps/backend):

| Addition | Evidence | Where |
|---|---|---|
| `leaveChannel` / server access in realtime | app patches `Server.prototype.use` to reach the private io server | `@tatara/realtime` |
| Audit-log port (`audit(tx, {orgId, actor, action, target})`) | `src/core/audit/index.ts`; authz has its own audit only | new `@tatara/audit` or core |
| Notification preferences: quiet hours, digest, urgency rules | `modules/comms/services/preferences.ts`, second app after sana → strong | `@tatara/notifications` |
| Upload content validation (SVG sanitiser, charset) | `modules/branding/services/assets.ts` (595 LOC) | `@tatara/storage` |
| AI fixture provider for tests, retry profiles (interactive vs batch), residency guard | `src/core/ai/` (~430 LOC) | `@tatara/ai` / `@tatara/testing` |
| Secret redaction of path params in logs/traces | `src/core/http/redact.ts` | `@tatara/http` / observability |

Not recommended for tatara: sana's approvals and automations (>5k LOC, domain-specific). Revisit only
if a second app needs them.

## 4. Direction

**Optimise for "every app can upgrade."** Three apps sit on three different CLI versions and one is
nine minors behind. A framework that can't be upgraded turns into three forks.

1. **Thin templates, fat packages.** Generated code should be wiring plus app-owned extension points;
   behaviour lives in versioned packages. Upgrades then become dependency bumps, not 3-way merges.
2. **Upgrade is a tested feature.** Add an e2e scenario that runs `tatara upgrade` from each published
   minor to HEAD. Acceptance test: meemain-backend reaches the latest release with `pnpm verify`
   green.
3. **One primitive per concern.** Shared lock/timeout/retry/lifecycle phases in core; events, jobs,
   email and notifications compose them instead of re-implementing them.
4. **Harvest from apps through registries.** sana already uses 10 `tatara.json` registries. When a
   second app needs a pattern (entitlements, delete guards, notification preferences), promote it to
   a package with a registry-based extension point.
5. **Production defaults.** Correct shutdown order, readiness that tells the truth, glibc images, timeouts
   on every outbound call.

## Suggested sequencing

1. **Release A (security/correctness)**: #1–3, #5–7 (+ #4 once decided). Patch releases.
2. **Release B (lifecycle)**: #8–13, core shutdown phases, readiness.
3. **Release C (upgrade)**: #14–17, upgrade e2e, then migrate meemain as the proof.
4. **Release D (consolidation)**: shared primitives, template thinning, P1/P2 leftovers, authz perf.
5. **Then modules**, starting with locks, job idempotency, http-client, notification preferences.

## Decisions (2026-12-02)

- #4: granting roles and permission overlays requires its own dedicated permission.
- Base image: keep Alpine (smaller, faster deploys); `slim` only where Alpine breaks (temporal).
- Entitlements becomes a tatara package.
- Also mine hackathon (`sana-devteam/hackathon` apps/backend, `hackathon-backend`) for feedback.

## Progress (2026-12-02)

- Merged into `integrate/refinement`: authz security, CLI upgrade (incl. `tatara status`, upgrade e2e from 0.15.2 and 0.21.0), lifecycle/shutdown phases, email/notifications/i18n fixes.
- Found: generated apps never wire `@tatara/email`'s queue, suppression or unsubscribe; every email goes straight to the mailer. Becomes the "email delivery" feature in wave 2 (with suppression precedence: bounce/complaint must replace "unsubscribed").
- e2e scenarios bind fixed host ports: only one e2e run at a time per machine.
- Merged: `@tatara/entitlements` + addon (maps sana's requireModule/enforceLimit/overrides; product lines and billing stay in apps), app-feedback fixes (keycloak service detection + race, Retry-After, `onConnect` via `src/core/db/connection.ts`, `NODE_IMAGE` slot: slim only with temporal).
- Next batch adds: **image size** (generated images measure ~1 GB on both Alpine and slim — prune dev deps / bundle for production); **GCS driver in templates** (ejari runs GCS; templates only offer local|s3); unique constraints on better-auth account/member tables (duplicate memberships still possible).
- All planned work merged into `integrate/refinement` (wave 2–3: email delivery, primitives/perf, jobs+locks, notification preferences, ai, storage, http/api keys, realtime/cache/observability, deploy images + `tatara remove`, audit + delete guards, upgrade fixes from real-app runs).
- Verified: `pnpm verify` 0 (1488 tests); full e2e matrix 34/34 on a version-packages'd copy (CLI 0.25.0); upgrades of clones of meemain (0.15.2), ejari, hackathon, sana reach 0.25.0.
