# @tatara/email

## 0.5.2

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.5.1

### Patch Changes

- ca82802: The email queue now empties a job's `variables` once it is sent, failed for good or cancelled; the send log keeps their hash. Before, every queued email kept its content in `email_jobs` for good, including sign-in codes, reset links and invitation links sent through `sendEmail`. `EmailJobPatch` gains `variables`: an app with its own `EmailQueueStore` must write it in `update` and `updateWhere` (the Drizzle, Prisma and memory stores do). Jobs finished before this release keep their content; clear them with `UPDATE email_jobs SET variables = '{}' WHERE status IN ('sent', 'failed', 'cancelled')`.

## 0.5.0

### Minor Changes

- 63f12a9: Breaking for custom stores: `EmailQueueStore.update(id, patch, lease?)` now returns whether it updated, and with `lease` updates only a "processing" job whose `claimedUntil` equals it. The queue renews a batch's leases once half spent and makes every status change conditional on its lease, so a reclaimed job isn't sent or overwritten by the old worker. After a successful send, a failing status update or send-log write is logged instead of retrying the email.
- 63f12a9: Drizzle (`@tatara/email/drizzle`) and Prisma (`@tatara/email/prisma`) queue and suppression stores, with lease-conditional updates. A bounce or complaint now replaces an existing "unsubscribed" suppression (custom `SuppressionStore.add` must do the same). New: `messageVariables`/`renderMessage` for pre-rendered mail, `runEmailQueue`, `memoryReplayGuard`, `appendUnsubscribeLink`; rendered content may carry headers, tags and priority.

### Patch Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.
- 63f12a9: `@tatara/core` holds the shared primitives: `withTimeout` and `TimeoutError`, `sleep`, `backoff` (jittered exponential, or listed delays) and `retry`, and `createLock`/`Lock` (renewal, and an AbortSignal when the lock is lost). The cache's `lock`, jobs' `withLock` (now with `renew`) and new `redisLock`, the events relay and realtime timeouts, and the email, AI and job retries use them. Job and event retries add up to 20% jitter. `backoffDelay` from `@tatara/jobs` is deprecated. `@tatara/cache` and `@tatara/ai` now peer on `@tatara/core`.
- 63f12a9: An "unsubscribed" suppression cancels only jobs with an unsubscribe link; bounces and complaints still cancel every job. The layout drops a `primaryColor` that isn't a hex or named color, and a `language` that isn't a language tag.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.4.2

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.
- Updated dependencies [9b9ac7f]
  - @tatara/core@0.2.1

## 0.4.1

### Patch Changes

- Updated dependencies [1882c35]
  - @tatara/core@0.2.0

## 0.4.0

### Minor Changes

- 1dda450: `@tatara/email`: `send` resolves to `{ id }` (the provider message id) and takes `cc`, `bcc`, `headers`, `attachments`, `priority`, and Mailgun `variables` and `tags`; `text` is optional when there is `html`. New: a durable queue over an app-implemented `EmailQueueStore` (`createEmailQueue`: `enqueue`, `hold`/`release`/`drop`/`discard`, `cancel`, `status`, `process` with retries and backoff, send log, and a lease per claimed job (`leaseMs`, default 5 minutes; `claimDue(now, limit, leaseUntil)` reclaims "processing" jobs whose `claimedUntil` passed, counting the crashed attempt); `definitionRenderer` for `defineEmail` templates), a per-org suppression list over a `SuppressionStore` keyed by `emailHash` (`createSuppressionList`), signed unsubscribe tokens with RFC 8058 headers and page helpers (`createUnsubscribeTokens`, `unsubscribeHeaders`, `createUnsubscribePage`), the Mailgun webhook (`createMailgunWebhook`, `verifyMailgunSignature`), a branded RTL-aware layout and blocks (`wrapEmailContent`, `createEmailButton`, ...), `substitutePlaceholders`, `escapeHtml`, `hashVariables`, `createLanguageResolver`, and memory stores. `@tatara/notifications`: `PushContent` takes `imageUrl` and a web-push `link`, sent by `fcmPush`. `@tatara/cli`: the email template's test expects the `{ id }` result.

## 0.3.0

### Minor Changes

- 6bcea69: `@tatara/notifications`: `notify({ orgId, to, notification, data })` for in-app, email, SMS and push. Recipients are a user, users, a role or a permission; delivery goes through jobs (fan-out, then one delivery per user), each channel once per recipient, deduped by `idempotencyKey`. `defineNotification` templates in `notifications/*.ts`, Drizzle and Prisma stores, Twilio and FCM senders (console fallbacks). `@tatara/email`: a Mailgun driver and `defineEmail` templates. New `notifications` add-on (brings jobs and the cache): the inbox routes, push tokens, `SMS_DRIVER`/`PUSH_DRIVER`. Codemod 0.11.0 `email-v2`.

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
