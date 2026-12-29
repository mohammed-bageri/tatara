# @tatara/notifications

## 0.6.1

### Patch Changes

- Updated dependencies [14581b9]
- Updated dependencies [14581b9]
  - @tatara/auth@0.10.0

## 0.6.0

### Minor Changes

- 79bbb32: Require Hono 5 (`hono@^5`). In app code, `c.req.json()` now returns `unknown` and `c.req.query()` values may be `undefined`; signed cookies issued under Hono 4 no longer verify. See Hono's migration guide.

### Patch Changes

- Updated dependencies [79bbb32]
- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0
  - @tatara/http@0.10.0
  - @tatara/auth@0.9.0

## 0.5.0

### Minor Changes

- 63f12a9: Notification categories (`defineNotificationCategory`, with default channels, urgency, `required` and digest mode) and per-user, per-org preferences (`createNotificationPreferences`): channel switches per category, quiet hours with a timezone, and hourly or daily email digests. `createNotifier({ preferences })` asks them after `allow`; urgent notifications and in-app go at once, held channels wait in the preference store until `release()` sends them, and the new `notifications.digest` consumer sends each digest as one email. Memory, Drizzle (pg/mysql) and Prisma preference stores. New `@tatara/notifications/routes`: `notificationRoutes()` serves the inbox, push tokens and `GET|PATCH /preferences`.

### Patch Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.
- 63f12a9: `notify()` queues the schema-parsed data (defaults and transforms applied), not the raw input. Senders' `SendOptions` now also carry `orgId` and `language`.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/auth@0.8.0
  - @tatara/http@0.9.0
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

### Patch Changes

- 1dda450: The email sender may return a value (e.g. `@tatara/email`'s `{ id }`); it is ignored.

## 0.3.0

### Minor Changes

- c0671ca: `@tatara/notifications`: in-app notifications can be stored as `titleKey`/`bodyKey`/`params` and translated when read, in the reader's language (`localizeNotification`, `translate` option); text notifications are unchanged. Channels can be `delivery: { email: "at-least-once" }` (pending, sent, marked sent; resent after a crash), at-most-once stays the default, and every sender gets a stable `{ idempotencyKey }`. `InAppContent` is now text or keys, so `title` may be undefined in code that reads it. Generated apps get `title_key`, `body_key`, `params` and `delivered_*` columns and `services/translate.ts`; existing apps need those columns (and a migration) only to use keys or at-least-once.

## 0.2.0

### Minor Changes

- 0d778b3: `authz.grantSystemRole(orgId, userId, key)`; generated apps with organizations make an org's creator its `admin` in their own `auth.ts` (and `authzOrganizationHooks` takes `creatorRole`). The notifier takes `allow({ userId, notification, channel, data })`, so the app decides who gets which channel. `sanitizeHtml` (`@tatara/core/html`, with `sanitize-html` installed). `tatara add <add-on…>` adds add-ons to an existing app. Observability registers in-thread ESM hooks (`module.registerHooks`) where Node has them, so Node 26 prints no deprecation; `@tatara/observability/hooks`.

### Patch Changes

- Updated dependencies [0d778b3]
  - @tatara/core@0.1.3

## 0.1.0

### Minor Changes

- 6bcea69: `@tatara/notifications`: `notify({ orgId, to, notification, data })` for in-app, email, SMS and push. Recipients are a user, users, a role or a permission; delivery goes through jobs (fan-out, then one delivery per user), each channel once per recipient, deduped by `idempotencyKey`. `defineNotification` templates in `notifications/*.ts`, Drizzle and Prisma stores, Twilio and FCM senders (console fallbacks). `@tatara/email`: a Mailgun driver and `defineEmail` templates. New `notifications` add-on (brings jobs and the cache): the inbox routes, push tokens, `SMS_DRIVER`/`PUSH_DRIVER`. Codemod 0.11.0 `email-v2`.

### Patch Changes

- Updated dependencies [315003d]
  - @tatara/core@0.1.2
