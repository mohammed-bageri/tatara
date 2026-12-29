# @tatara/cli

## 0.27.0

### Minor Changes

- 14581b9: Claude as a third AI provider (`claude`, `ANTHROPIC_API_KEY`), and `api: "responses"` for OpenAI, which gpt-6 models need for tools.
- 14581b9: `@tatara/mcp` and the `mcp` add-on: people connect Claude, ChatGPT and other AI products to the app and use it with their own permissions. Tools are files in a module, checked for permission, plan and limits on every call. Sign-in runs on Better Auth, for one organization at a time, and a disconnect ends access at once. `toAITools` gives the same tools to an assistant built into the app.

### Patch Changes

- 14581b9: `tatara new` with the `ai` add-on and pnpm no longer stops at `ERR_PNPM_IGNORED_BUILDS` for protobufjs.
- 14581b9: New apps with the `authz` and `cache` add-ons share the permission cache, so a role taken away stops working in every process within a second instead of 30. In an existing app, add `sharedCache: cache` to `createAuthz`.
- 14581b9: Apps get better-auth 1.7.32.

## 0.26.3

### Patch Changes

- 7a3ff2d: `tatara add` / `tatara upgrade` edit pnpm-workspace.yaml's `allowBuilds` with a YAML parser: comments, values and entries the app set to false are kept in every form of the map.

## 0.26.2

### Patch Changes

- 97fbac9: `tatara add` / `tatara upgrade` match single-quoted `allowBuilds` entries and leave a pnpm-workspace.yaml `allowBuilds` they cannot rewrite safely unchanged, instead of writing a duplicate key.

## 0.26.1

### Patch Changes

- 682b6d8: `tatara sync` and `tatara check` no longer read a mount written inside another string of `defineRoutes`, and `tatara add` / `tatara upgrade` keep a single `allowBuilds` key when pnpm-workspace.yaml writes it inline or with a comment.

## 0.26.0

### Minor Changes

- 79bbb32: New apps get Hono 5, openai 7, @google/genai 3, croner 11, @google-cloud/storage 9, Biome 2.6 and the latest minor releases of the other dependencies.
- 79bbb32: Generated apps work with Hono CLI the way Hono's docs show: `npx hono request /health src/apps/api/app.ts`. Each HTTP app's `app.ts` default-exports the app, `env.ts` loads `.env` when `NODE_ENV` is unset, development logs go to stderr, `@hono/cli` is a devDependency and AGENTS.md documents it. `tatara sync` now writes the route mounting as plain `app.route(...)` calls (`mountRoutes` in `src/generated/routes.ts`). `tatara upgrade` brings existing apps along.

## 0.25.1

### Patch Changes

- ca82802: The email queue now empties a job's `variables` once it is sent, failed for good or cancelled; the send log keeps their hash. Before, every queued email kept its content in `email_jobs` for good, including sign-in codes, reset links and invitation links sent through `sendEmail`. `EmailJobPatch` gains `variables`: an app with its own `EmailQueueStore` must write it in `update` and `updateWhere` (the Drizzle, Prisma and memory stores do). Jobs finished before this release keep their content; clear them with `UPDATE email_jobs SET variables = '{}' WHERE status IN ('sent', 'failed', 'cancelled')`.

## 0.25.0

### Minor Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.
- 63f12a9: Add the `audit` and `delete-guards` add-ons. `audit` writes the table (Drizzle Postgres/MySQL, Prisma), `src/core/audit` with `audit` and `auditLog`, an `auditActions` tatara.json registry (`<module>/audit/index.ts`) and, with authz, `GET /api/audit` behind `audit_log:read` and authz's changes copied into the log. `delete-guards` adds `src/core/delete-guards` (`assertDeletable`, `defineDeleteGuard`), a `deleteGuards` registry (`<module>/delete-guards/*.ts`), the `tatara make delete-guard <resource> --module <module>` generator, and resources made with `tatara make resource` check the guards before deleting. e2e scenarios `dz-pg-audit` and `pr-my-audit`.
- 63f12a9: Generated apps: `TRUSTED_PROXY_HEADER` and `ORIGIN_SECRET` (optional) wired into `createApp({ trustProxy })` and `requireOriginSecret`; `src/core/http/redact.ts` hides secret path parameters (password reset, unsubscribe tokens) from logs and traces; `idempotent()` in `#core/http/idempotency` with the cache. New `api-keys` add-on (needs authz): `api_keys` table (Drizzle, Prisma), `/api/api-keys` routes behind `api_key:read`/`api_key:manage`. better-auth `accounts` are unique on (providerId, accountId) and `members` on (organizationId, userId). `tatara upgrade` adds these to unchanged files and lists the rest, with the migration and a duplicate clean-up.
- 63f12a9: `tatara remove <addon…> [--dry-run]`: the inverse of `tatara add`. Deletes the files only the add-ons generated when the app never changed them, rewrites shared generated files without their contributions (or takes the lines out of files the app changed, when that is unambiguous), and drops their packages, scripts, env variables, compose services and registries. Refuses while another selected add-on needs one of them, and lists the files the app changed for removal by hand.
- 63f12a9: Smaller, faster generated Docker images: production dependencies install in a parallel `deps` stage and the runtime is the plain Node image (no package manager, corepack/pnpm or bun), type declarations and source maps are pruned, Temporal keeps only its own platform's core bridge and Prisma only the chosen database's query compiler. Adds a `/ready` HEALTHCHECK (`HEALTHCHECK_URL=` turns it off for processes without HTTP), caches pnpm's corepack download, and keeps tests and local files out of the build context. Measured: full Drizzle app 573 → 353 MB, Prisma 831 → 564 MB, Temporal 974 → 567 MB, bun 582 → 294 MB.
- 63f12a9: Apps with email and a database send through the email queue: `sendEmail`/`sendTemplate` queue (idempotency key, org, language, optional unsubscribe link) and send at once; a schedule (jobs) or the api process retries. Notification emails are queued with their key, org, language and an unsubscribe link. New tables `email_jobs`, `email_send_log`, `email_suppressions`; routes `/api/email/unsubscribe/{token}` and `/api/email/webhooks/mailgun`; env `EMAIL_UNSUBSCRIBE_SECRET`, `MAILGUN_WEBHOOK_SIGNING_KEY`. `tatara upgrade` adds them to unchanged files and lists the rest, plus the migration to generate.
- 63f12a9: Add `@tatara/entitlements` and the `entitlements` add-on: features and limits declared per module in `entitlements/index.ts` (discovered through a tatara.json `registries` entry the add-on writes), granted by plans and per-org overrides that may expire, resolved with a cache that a shared `@tatara/cache` invalidates across processes. `requireFeature` / `enforceLimit` answer 403 `ENTITLEMENT_FEATURE_DENIED` / `ENTITLEMENT_LIMIT_EXCEEDED`; Drizzle (Postgres, MySQL) and Prisma tables, `GET /api/entitlements/me`, admin-app routes for plans and overrides, and `entitlements:plan` / `entitlements:override` commands. `tatara add` now merges the registries an add-on declares into tatara.json.
- 63f12a9: Notifications: generated apps get notification preferences (categories, quiet hours, digests; tables `notification_preferences` and `deferred_notifications`, `schedules/release.ts`, `consumers/digest.ts`), and the inbox routes file is now a few lines mounting `notificationRoutes` from `@tatara/notifications/routes`. `tatara upgrade` replaces an unchanged routes file with that wiring and says what to change in a customised one.
- 67efd34: `tatara make resource` (and the `projects` example) in apps with organizations now scope every row to the caller's org: an `orgId` column with an index, every query filtered by it, routes passing the org `requireOrg()` resolved (also without the authz add-on), and a generated test that another org gets 404. Before, any org member could list, read, update and delete every org's rows. Route summaries read "an invoice", not "a invoice".
- 63f12a9: `tatara upgrade` moves old apps reliably: every generated file is tracked (env templates, modules, Prisma models), baselines render lazily and survive being offline, CRLF checkouts and prereleases are handled, packages are never raised past the migrated code, `--dry-run` reports what a real run would do, kept files are listed (`--diff` prints them). New `tatara status` lists generated files the app changed. The tatara.json schema ships with the package and `$schema` points at it.
- 63f12a9: Storage apps: `STORAGE_DRIVER=gcs` (`GCS_BUCKET`, `GCS_PROJECT_ID`, `GCS_KEY_FILE`, `GCS_CREDENTIALS`; `@google-cloud/storage` is imported only for gcs and installed by the app when it uses it). The env schema requires the chosen driver's bucket; `S3_BUCKET` has no default any more. `@aws-sdk/s3-presigned-post` is added for form uploads. The `storage-uploads` codemod regenerates unchanged `src/core/storage/index.ts`, `env.ts` and `.env.example`, and lists the manual steps otherwise.

### Patch Changes

- 63f12a9: `tatara new` runs drizzle-kit and prisma through their JS entries, so the first migration works on Windows.
- 63f12a9: Generated database, cache and outbox pools close in the `close` shutdown phase, after servers and workers drain. Packages that use shutdown phases peer on `@tatara/core` ^0.2.3.
- 63f12a9: With `TATARA_PACKAGE_SPECS` set (e2e, bench), generated apps also override every `@tatara/*` package to the local builds, so peers resolve to them too.
- 63f12a9: Events on the Postgres jobs driver are no longer a double outbox. With the new `jobsExecutor` option (generated apps pass `inTransaction`), `emit` writes the `events.dispatch` job in the caller's transaction and stores the event as published, so the relay skips it; the relay writes jobs for other unpublished events in its own transaction. Each event is published exactly once. Other drivers are unchanged. Jobs: `JobDriver.transactional` (true on Postgres) and `jobs.enqueueMany(topic, payloads, options)`, one write for many jobs. Event stores: optional `insertPublishedEvents`, and `relayBatch` passes its transaction to `publish`.
- 63f12a9: `tatara add`, `remove` and `upgrade` install with `--no-frozen-lockfile` on pnpm, so they work in CI where pnpm freezes the lockfile by default.
- 63f12a9: The tatara.json schema accepts the `temporal` and `entitlements` addons.
- 63f12a9: `tatara upgrade` fixes from real apps: codemods see files earlier codemods moved (`--dry-run` no longer fails with ENOENT), email-delivery doesn't ask apps with jobs to run the queue in the api server, roles granting `member:update` also get `member:assign-roles` and `member:grant`, moved files are reported as moved, an unchanged notifier is regenerated without preferences when the app has no preferences service, and a tatara.json no release can generate (better-auth with only `orgs`) is compared against the nearest valid options, listing the files it could not compare.
- 63f12a9: `tatara db`, `tatara sync` (prisma generate) and generator formatting run tools through their JS entries, so they work on Windows.

## 0.24.0

### Minor Changes

- 23f6e48: Add the `temporal` add-on and `@tatara/temporal`: durable workflows on Temporal with a lazy client (idempotent starts, `TemporalUnavailableError` answered as 503), a worker app (`apps/temporal-worker`) that follows the app's shutdown, `workflows/`, `activities/` and `workflow-schedules/` module kinds discovered by `tatara sync`, schedules synced by the `temporal:schedules` deploy command, a local Temporal dev server in compose, and `make workflow | activity | workflow-schedule` generators.

## 0.23.0

### Minor Changes

- 2e6f792: `tatara check`: no `../` in side-effect imports, `vi.mock` or `vi.importActual`; `*.test.ts` only under a `tests/` folder (`tests-location`); a module's folders must be ones tatara discovers or a `registries` glob's folder (`module-folders`). A routes file's `defineRoutes` `app` and `basePath` must be string literals (`literal-base-path`), so `duplicate-base-path` sees every mount.

## 0.22.0

### Minor Changes

- 74c71d9: `tatara check` treats a module's `events/` as public, next to `services/` and `db/`: other modules import its domain event definitions to subscribe to them.
- 74c71d9: Every Drizzle app gets `db:migration-status`. `@tatara/db/drizzle-postgres` and `/drizzle-mysql` export `migrationStatus(url)`, the scaffolded `src/core/db/migrate.ts` re-exports it, and `tatara sync` passes it to `dbCommands` when that file exports it (manifest args listed under `optional` are passed only when exported). `tatara upgrade` adds it to an unchanged `src/core/db/migrate.ts` in existing Drizzle apps.

## 0.21.3

### Patch Changes

- 325d60f: **@tatara/cli**: Fix identifier collision in `tatara sync` when module names match kind folder names. Previously, all path segments matching kind names (routes, events, notifications, consumers, etc.) were filtered out, causing collisions when a module itself was named after a kind. Now only the kind folder in its expected position (`modules/<name>/<kind>` or `core/<area>/<kind>`) is removed from identifiers, preserving module names.
  
  **@tatara/http**: Fix `createPagination({ navigation: true })` to require `hasNext` and `hasPrev` as booleans in both the zod schema and TypeScript types. Previously these fields were optional in the types even when navigation was true.
  
  Note: Existing apps using `tatara sync` may see changed identifiers in generated files for modules whose names match kind folder names. This is expected and safe (generated files only).

## 0.21.2

### Patch Changes

- a15c818: `currentOrgId(c)` gives the org the request acts in. `requireOrg` answers a non-member 403 `NOT_ORG_MEMBER` (was `FORBIDDEN`), so clients can tell it from a missing permission; the i18n template translates it.

## 0.21.1

### Patch Changes

- 7f7c89f: `createApp({ redactPath })` hides path secrets from the request log. `requireOrg({ cookie })` falls back to a cookie when the header is missing. `requirePermission` answers 403 `PERMISSION_DENIED` with `details.permission` (was `FORBIDDEN`); the i18n template translates it.

## 0.21.0

### Minor Changes

- e3b78b2: 4xx errors take `(message?, { code?, details? })`: a specific code for the client (translated as `errors.<code>`), and details. NotFoundError's argument is its message now ("Job not found"); `tatara upgrade` rewrites existing calls (0.21 codemod). `realtime.attach(server, { channels, checkPermission, featureAllowed })` takes the channel checks, for apps whose authz lives in a module.

## 0.20.0

### Minor Changes

- a87e93e: Core holds no tables: new apps keep authz and events in src/modules/authz and src/modules/events, and `tatara upgrade` moves existing apps there (0.20 codemod). `tatara check` lets a module import another module's tables (db/) as well as its services. `createI18n({ searchNamespaces: true })` finds a key without a namespace inside every namespace, so modules own their error strings. `tatara new --help` lists every add-on.

## 0.19.2

### Patch Changes

- 2203ad7: `tatara sync` removes files in src/generated that an earlier sync wrote and nothing produces any more (only files with the sync header).

## 0.19.1

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.

## 0.19.0

### Minor Changes

- 22e28a7: tatara.json `registries`: app-declared discovery kinds. `tatara sync` writes each one's matched files to `src/generated/<name>.ts` as one typed list: the default, namespace (`"*"`) or a named export of each file; `each: "array" | "record"` for files that export a list or a map; `shape: "entries"` for `{ owner, file, value }` rows; `unique` for a duplicate check when the module loads.

## 0.18.0

### Minor Changes

- f14c4eb: tatara.json `paths`: where the app keeps what a package's commands and seeds import, when it isn't the default (e.g. `{ "#core/authz/index": "#modules/authorization/index" }`), so an app can keep a package's instance in a module.

## 0.17.0

### Minor Changes

- 855ba4f: `@tatara/ai`: one AI client over Gemini and OpenAI. `createAI({ providers, default, fallback, cooldownMs, logger, pricing })` with `generateText` (system, JSON mode, native PDF/image input, model, temperature, max tokens), `generateJson` (tolerant parse, optional schema) and `embed`. Falls back only on exhaustion errors (quota, billing, model unavailable) and tries an exhausted provider last for a cooldown window; reports who answered, usage and an estimated cost from an extensible pricing table. Typed `AIError` with `code` and `kind` (exhaustion, safety, auth, other). `@google/genai` and `openai` are optional peers. New `ai` add-on: `src/core/ai/index.ts` and the `AI_*`, `GEMINI_API_KEY` and `OPENAI_API_KEY` env vars.

## 0.16.0

### Minor Changes

- ec0bab8: `@tatara/events`: a transactional domain-event outbox. `defineEvent` / `defineSubscriber`, `createEvents({ store, transaction, events, subscribers, jobs, logger })` with `emit` / `emitMany` in the caller's transaction, `transaction` (publishes right after commit), `afterCommit`, the relay (lock, publish to the `events.dispatch` job, mark), per-subscriber deliveries with retries and dead letters, the reconcile sweep, prune, and their consumer and schedules. An `EventStore` the app implements over its tables, with a Drizzle Postgres store (`@tatara/events/drizzle`) and a memory store; `events:relay`, `events:retry` and `events:requeue-dead` commands. New `events` add-on (Postgres + Drizzle; brings jobs and the cache): `tatara sync` lists `events/*.ts` and `event-subscribers/*.ts` into `src/generated/events.ts` (with `EventPayloads`) and `src/generated/subscribers.ts`.

## 0.15.3

### Patch Changes

- 1dda450: `@tatara/email`: `send` resolves to `{ id }` (the provider message id) and takes `cc`, `bcc`, `headers`, `attachments`, `priority`, and Mailgun `variables` and `tags`; `text` is optional when there is `html`. New: a durable queue over an app-implemented `EmailQueueStore` (`createEmailQueue`: `enqueue`, `hold`/`release`/`drop`/`discard`, `cancel`, `status`, `process` with retries and backoff, send log, and a lease per claimed job (`leaseMs`, default 5 minutes; `claimDue(now, limit, leaseUntil)` reclaims "processing" jobs whose `claimedUntil` passed, counting the crashed attempt); `definitionRenderer` for `defineEmail` templates), a per-org suppression list over a `SuppressionStore` keyed by `emailHash` (`createSuppressionList`), signed unsubscribe tokens with RFC 8058 headers and page helpers (`createUnsubscribeTokens`, `unsubscribeHeaders`, `createUnsubscribePage`), the Mailgun webhook (`createMailgunWebhook`, `verifyMailgunSignature`), a branded RTL-aware layout and blocks (`wrapEmailContent`, `createEmailButton`, ...), `substitutePlaceholders`, `escapeHtml`, `hashVariables`, `createLanguageResolver`, and memory stores. `@tatara/notifications`: `PushContent` takes `imageUrl` and a web-push `link`, sent by `fcmPush`. `@tatara/cli`: the email template's test expects the `{ id }` result.

## 0.15.2

### Patch Changes

- c9627ee: `prepareTestDatabases({ migrate, seed?, fingerprint? })` builds a Postgres template database once and copies it per worker, rebuilding it only when the fingerprint changes (`fingerprintFiles`). Adds `cleanDatabase` (deletes only dirty tables, FK triggers off), per-worker Redis dbs (`workerRedisDb`, `workerRedisUrl`, `flushWorkerRedis`, refusing db 0), `separator` for worker database names, and `jsonOk` / `jsonPaginated` / `jsonErr` for `@tatara/http` bodies. Postgres apps' test setup now uses the template.
  
  `cleanDatabase({ roots })` cleans only the given tables and every table referencing them.

## 0.15.1

### Patch Changes

- 641e260: Realtime events reach clients as one `rt` envelope (`{ id, v, ch, ev, ts, data }`). Subscribe and
  unsubscribe acks are `{ ok, channel, code? }` with a machine deny code. `disconnectUser` and
  `disconnectOrg` take a reason and send `rt:closed { reason }` before closing; the socket lifetime
  is jittered by ±10% and closes with `session_invalid`. Channels may declare `permission` and
  `feature`, checked by the new `checkPermission` and `featureAllowed` options; `authorize` is
  optional; `attach` rejects reserved, malformed and duplicate names. `publishTo` is typed by the
  channel and never throws: a bad param, event or payload is logged and dropped. `SocketIdentity`
  takes an optional `sessionId`. The CLI's realtime template and agent notes follow the new format.

## 0.15.0

### Minor Changes

- 1869750: Roles carry `labels`, their name and description in other languages (`{ ar: { name, description } }`), on custom roles and built-in ones (`systemRoles[].labels`, kept in sync). New authz tables get a nullable `labels` column; existing tables work without it until an app passes labels. `addOverlay` now checks `canHoldRoles` too.

## 0.14.1

### Patch Changes

- d259711: `tatara sync` writes `src/generated/seeds.ts` only when the app has `@tatara/db` (installed or ejected), since the seed runner and `SeedDefinition` are its. An app with a database on its own client no longer gets a seeds list that cannot compile.

## 0.14.0

### Minor Changes

- c0671ca: `@tatara/notifications`: in-app notifications can be stored as `titleKey`/`bodyKey`/`params` and translated when read, in the reader's language (`localizeNotification`, `translate` option); text notifications are unchanged. Channels can be `delivery: { email: "at-least-once" }` (pending, sent, marked sent; resent after a crash), at-most-once stays the default, and every sender gets a stable `{ idempotencyKey }`. `InAppContent` is now text or keys, so `title` may be undefined in code that reads it. Generated apps get `title_key`, `body_key`, `params` and `delivered_*` columns and `services/translate.ts`; existing apps need those columns (and a migration) only to use keys or at-least-once.

## 0.13.2

### Patch Changes

- 2173039: CORS belongs to the app: generated apps call Hono's `cors()` in `src/apps/http.ts`, with `corsOrigin` for exact origins and `*.` patterns, so the allowed headers and origins are theirs to change. `createApp`'s `cors` option is optional and deprecated (existing apps keep working), and the `allowOrigin` option from 0.1.3 is gone: an origin kept in the database is now just a check inside the app's `origin` function.

## 0.13.1

### Patch Changes

- 6d1dd5a: Notifying by role (`to: { role }`) in apps with organizations and authz reaches holders of the authz role. It used to match better-auth's member role, which is only owner or member since 0.13.0, so it reached nobody. `tatara upgrade` regenerates an untouched notifier, or says what to change.

## 0.13.0

### Minor Changes

- d9f9578: Org access belongs to authz; better-auth's member role is membership only.
  
  - `authzPlugin(authz, options)` from `@tatara/authz/better-auth`: the creator of an org gets `admin`, a member removed or leaving loses their authz access, member roles are kept to `owner` and `member`, and `endpoints` puts better-auth's org endpoints behind authz permissions. Generated apps guard the member and invitation lists with `member:read`.
  - **Breaking:** built-in roles no longer follow better-auth's member role or user role. `SystemRole.heldBy` says who holds a role without an assignment: `"members"` (every member of the org) or `"identity"` (holders of that identity-provider role, e.g. `staff` or Keycloak roles). An org member's better-auth role `admin` no longer grants authz's `admin`.
  - `tatara upgrade` (0.13.0) adds `heldBy` to `member`, `staff`, and, in Keycloak apps, every role; it says how to move `auth.ts` to `authzPlugin`.

## 0.12.0

### Minor Changes

- 0d778b3: `authz.grantSystemRole(orgId, userId, key)`; generated apps with organizations make an org's creator its `admin` in their own `auth.ts` (and `authzOrganizationHooks` takes `creatorRole`). The notifier takes `allow({ userId, notification, channel, data })`, so the app decides who gets which channel. `sanitizeHtml` (`@tatara/core/html`, with `sanitize-html` installed). `tatara add <add-on…>` adds add-ons to an existing app. Observability registers in-thread ESM hooks (`module.registerHooks`) where Node has them, so Node 26 prints no deprecation; `@tatara/observability/hooks`.

## 0.11.1

### Patch Changes

- 1902880: Apps with the email add-on and no `emails/*.ts` templates typecheck again (`sendTemplate` read an empty list as `never`).

## 0.11.0

### Minor Changes

- b9fca8f: `@tatara/cache`: one cache contract (`get/set/del/delPrefix/add/take/increment/wrap/lock`, `orgKey`/`userKey`) with memory, Redis and Postgres (unlogged table in its own schema) drivers. New `cache` add-on: `cache` from `#core/cache/index`, picked with `CACHE_DRIVER` (Redis by default, memory in tests).
- 6170cca: `@tatara/http`: `rateLimit` (fixed window over any counter, 429 RATE_LIMITED with Retry-After, fails open), `clientIp`/`withClientIp` (trusted proxy hops), cursor pagination (`cursorQuerySchema`, `cursorPage`, `encodeCursor`/`decodeCursor`), CORS origin patterns (`https://*.example.com`), per-path request timeouts (504 REQUEST_TIMEOUT), and `startServer({ onServer })`. Generated apps time out requests after `REQUEST_TIMEOUT_MS`, give better-auth the caller's real address (`TRUSTED_PROXY_HOPS`), and with the cache add-on get `limitRequests`. New `tatara contracts` writes each app's OpenAPI document and TypeScript types for openapi-fetch clients (`--check` for CI). Codemod 0.11.0 `http-limits`.
- 3fac4cc: Jobs v2: one job envelope (`id, topic, data, orgId, attempt, maxAttempts`) over drivers — `inline` (tests), `postgres` (`tatara.jobs`, SKIP LOCKED; a transactional outbox with `{ executor }`), `bullmq` (default) and `kafka` (kafkajs; delayed and dead topics). Retries double from `backoffMs`; `onDeadLetter` runs once, after the last attempt; a payload that doesn't validate is dead at once. `createJobs<TopicsOf<typeof consumers>>` types `enqueue`. Schedules lock through any `lock()` (the cache), get `forEachOrg`, and can be started from outside: `schedule:run` and `triggerSchedule` for an HTTP trigger. Generated apps pick `JOBS_DRIVER`, bring the cache add-on with jobs, and mount `POST /internal/schedules/:name` when `SCHEDULE_TRIGGER_SECRET` is set. Codemod 0.11.0 `jobs-drivers`.
- 6bcea69: `@tatara/notifications`: `notify({ orgId, to, notification, data })` for in-app, email, SMS and push. Recipients are a user, users, a role or a permission; delivery goes through jobs (fan-out, then one delivery per user), each channel once per recipient, deduped by `idempotencyKey`. `defineNotification` templates in `notifications/*.ts`, Drizzle and Prisma stores, Twilio and FCM senders (console fallbacks). `@tatara/email`: a Mailgun driver and `defineEmail` templates. New `notifications` add-on (brings jobs and the cache): the inbox routes, push tokens, `SMS_DRIVER`/`PUSH_DRIVER`. Codemod 0.11.0 `email-v2`.
- 315003d: Operations. `@tatara/core`: a `deploy` command (commands with `phase: "deploy"` every deploy, `phase: "once"` once per database, recorded in a ledger; `db:migrate` runs first, `authz:sync-permissions` after), `createEncryption` (AES-256-GCM, rotatable keys), `randomCode`/`numericCode`/`randomToken`/`hashToken`/`safeEqual`, and `cleanText`/`safeUrl` with the `text()`/`url()` zod fields. `@tatara/db`: `commandLedger(url)` per driver; a Postgres reset also drops the `tatara` schema. New `@tatara/observability` and `observability` add-on: OpenTelemetry traces and metrics over OTLP/HTTP with auto-instrumentation, Hono request spans, trace ids on log lines, instrumented processes through `--import ./dist/apps/instrument.mjs`. Codemod 0.11.0 `deploy-ledger`.
- 3d71569: `@tatara/realtime`: socket.io with single-use tickets (through the cache), per-user and per-org rooms, module channels (`defineChannel`: a name pattern, `authorize`, zod-checked events), `publishToUser` / `publishToOrg` / `publishTo` from any process (Redis adapter and emitter; a publish has left the process when it resolves), `disconnectUser` / `disconnectOrg`, and a `realtime:publish` command. New `realtime` add-on: `POST /api/realtime/ticket`, the api attaches sockets on its own port (`startServer({ onServer })`), `channels/*.ts` convention, and with notifications every inbox entry is pushed as `notification.created`.

## 0.10.0

### Minor Changes

- b0727b7: The app owns its auth. Generated apps keep auth in `src/modules/users` (built with `createAuthInstance`), compose HTTP in `src/apps/http.ts`, and with the admin add-on get a `staff` module with its own better-auth. Requests name their org (`requireOrg()`, `x-org-id`); a Keycloak token's `organization` claim decides which orgs its user may act in; authz has no default org, so single-tenant apps set `singleTenant`. `tatara upgrade` moves existing apps (codemod 0.10.0). The MySQL test reset deletes rows instead of truncating.

## 0.9.2

### Patch Changes

- ae73adc: Label better-auth routes as "better-auth" in `tatara routes`. Routes tagged "Auth" (from better-auth's merged OpenAPI document) now show their auth provider instead of "authenticated" or "public", making them easily identifiable. Also uses operation description as fallback when summary is missing.

## 0.9.1

### Patch Changes

- 60c3459: Fix `tatara routes` to include better-auth endpoints. The command now fetches the OpenAPI spec from `/openapi.json` instead of calling `getOpenAPI31Document` directly, ensuring routes added via async extend callbacks are included. Also improves guard labeling for API-key security schemes.

## 0.9.0

### Minor Changes

- fd669b1: Generated apps are smaller:
  - tatara's own wiring tests no longer go into apps; the e2e matrix runs them.
  - `@tatara/authz` ships the Prisma and Drizzle stores (`prismaAuthzStore(db)`, `drizzleAuthzStore(db, tables)`).
  - The db, authz, email, storage and jobs commands and seeds come from their packages. Packages declare them in a `"tatara"` field, and `tatara sync` wires them into `src/generated`. An app's own command with the same name wins.
  
  `tatara upgrade` now bumps every `@tatara/*` dependency to this CLI's version and installs before syncing. The 0.9.0 codemods remove the copies that are no longer needed.

## 0.8.0

### Minor Changes

- b9ff8c7: `tatara eject <package> [--with-dependents]` copies a package's source into `src/ejected/<name>` and points the app's imports at it. After that, `tatara upgrade`, `sync` and the generators use the app's copy. Library packages now ship their `src` (without tests), so they can be ejected.

## 0.7.0

### Minor Changes

- 994eb9d: Generated apps use `@tatara/storage`, `@tatara/email`, `@tatara/i18n` and `@tatara/jobs`. Each add-on keeps one short config file (`src/core/<addon>/index.ts` or `send.ts`), and the worker and cron apps call `startWorker`/`startCron`. `tatara upgrade` runs the 0.7.0 `addon-packages` codemod, which moves each add-on on its own.

## 0.6.0

### Minor Changes

- 2324281: Generated apps with the permission system use `@tatara/authz`: `src/core/authz/index.ts` creates the app's `authz` from its store, catalog and built-in roles, and the authorization routes come from the package. The ORM store stays in the app. `tatara upgrade` runs the 0.6.0 `authz-package` codemod.

## 0.5.0

### Minor Changes

- fa60688: Generated apps use `@tatara/auth` (guards, principal middleware, OpenAPI merge, dev outbox, test helpers) and `@tatara/keycloak` (the `keycloakTokens()` plugin and test signer). `tatara upgrade` runs the 0.5.0 `auth-package` codemod, which moves unchanged files and reports customised ones.

## 0.4.0

### Minor Changes

- 6fac954: Generated apps use the new `@tatara/db` (`newId`, `defineSeed`, per-driver admin helpers and per-ORM `migrateDatabase` in sub-paths) and `@tatara/testing` (in-process API `client`, one database per test worker). `src/core/db/admin.ts` and `migrate.ts` become one-line re-exports naming the app's driver. `app.ts` only contains the OpenAPI and error-message callbacks when a feature needs them. `tatara upgrade` moves existing apps over (codemod `db-testing`).

## 0.3.0

### Minor Changes

- 23bec93: Generated apps use the new `@tatara/http` package (`createApp`, `mountRoutes`, `serveOpenApi`, `handleErrors`, `startServer`, errors and the response envelope) instead of copied files; `app.ts` stays in the app as short, plain-Hono wiring. Browser clients can read better-auth's `set-auth-token` header. `tatara upgrade` moves existing apps onto it (codemod `http-package`).
