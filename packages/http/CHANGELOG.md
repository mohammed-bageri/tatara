# @tatara/http

## 0.10.0

### Minor Changes

- 79bbb32: Require Hono 5 (`hono@^5`). In app code, `c.req.json()` now returns `unknown` and `c.req.query()` values may be `undefined`; signed cookies issued under Hono 4 no longer verify. See Hono's migration guide.

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.9.0

### Minor Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.
- 63f12a9: `createApp({ trustProxy })` makes `clientIp(c)` (no options) follow the app's trusted hops or proxy header, and adds `ip` to the request log. `requireOriginSecret({ secret })` refuses requests without the edge's secret header (timing-safe; several secrets while rotating; no-op unset). `redactSecretPaths(["/api/invitations/:code"])` for `redactPath` in logs and traces. `idempotency({ store, scope })` replays responses per Idempotency-Key and caller (409 in flight, 422 for another body, 5xx not kept, store keys hashed, large or streamed responses not kept). `jsonWithEtag(c, data, { version })`, `weakEtag`, `etagMatches` for 304s.

### Patch Changes

- 63f12a9: Generated database, cache and outbox pools close in the `close` shutdown phase, after servers and workers drain. Packages that use shutdown phases peer on `@tatara/core` ^0.2.3.
- 63f12a9: `startServer` drains in the shutdown's drain phase, before connections the app opened lazily close; idle keep-alive connections close at once and connections still busy after `drainTimeoutMs` (default 10 s) are dropped, so a hung request can't hold shutdown open.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.8.1

### Patch Changes

- f33ac36: `trustedClientIp` counts an empty X-Forwarded-For entry as a hop and returns only a valid IP, so a trailing empty entry no longer hands trust to a client-sent address.

## 0.8.0

### Minor Changes

- 74c71d9: `corsOrigin(origins, { nestedSubdomains: true })`: a `https://*.example.com` pattern also matches deeper subdomains (`a.b.example.com`). Off by default; still https-only, dot-bounded, apex not included.

## 0.7.0

### Minor Changes

- 60bffa9: Add optional `validation` parameter to `createRouter(options)` and `handleErrors(options)` to customize validation hook behavior. Allows configuring message format (`"generic"` or `"first-issue"`), status code, and detail shape. Defaults remain unchanged for backward compatibility.

## 0.6.1

### Patch Changes

- 325d60f: **@tatara/cli**: Fix identifier collision in `tatara sync` when module names match kind folder names. Previously, all path segments matching kind names (routes, events, notifications, consumers, etc.) were filtered out, causing collisions when a module itself was named after a kind. Now only the kind folder in its expected position (`modules/<name>/<kind>` or `core/<area>/<kind>`) is removed from identifiers, preserving module names.
  
  **@tatara/http**: Fix `createPagination({ navigation: true })` to require `hasNext` and `hasPrev` as booleans in both the zod schema and TypeScript types. Previously these fields were optional in the types even when navigation was true.
  
  Note: Existing apps using `tatara sync` may see changed identifiers in generated files for modules whose names match kind folder names. This is expected and safe (generated files only).

## 0.6.0

### Minor Changes

- 7f7c89f: `createApp({ redactPath })` hides path secrets from the request log. `requireOrg({ cookie })` falls back to a cookie when the header is missing. `requirePermission` answers 403 `PERMISSION_DENIED` with `details.permission` (was `FORBIDDEN`); the i18n template translates it.

## 0.5.0

### Minor Changes

- cbe1757: Event definitions take an optional `label` (how a UI names the event). `isBlockedResponse(error)` from @tatara/ai tells a safety refusal from a failed request. `clientIp(c, { trustedHeader })` reads the address the app's own proxy sets (x-real-ip, cf-connecting-ip). More tests for the database error helpers.

## 0.4.0

### Minor Changes

- e3b78b2: 4xx errors take `(message?, { code?, details? })`: a specific code for the client (translated as `errors.<code>`), and details. NotFoundError's argument is its message now ("Job not found"); `tatara upgrade` rewrites existing calls (0.21 codemod). `realtime.attach(server, { channels, checkPermission, featureAllowed })` takes the channel checks, for apps whose authz lives in a module.

## 0.3.1

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.
- Updated dependencies [9b9ac7f]
  - @tatara/core@0.2.1

## 0.3.0

### Minor Changes

- 1882c35: `@tatara/http`: `tryDecodeCursor(schema, cursor)`, null for a cursor that doesn't parse.

### Patch Changes

- Updated dependencies [1882c35]
  - @tatara/core@0.2.0

## 0.2.0

### Minor Changes

- 279dda4: `@tatara/http`: `handleErrors` options `translate` (code → localised message, with `codeTranslator(keys, t)`), `mapError` (app mappers that turn SDK / database errors into AppErrors), `codes` (rename codes in responses), `validationStatus` (400 or 422), `exposeErrors`, `redact` and `logger`. `createPagination({ sizeKey, navigation, emptyTotalPages, maxSize })` for the app's own pagination query/meta/schema/response, `success(data, message)`, `errorBody`, `contentDisposition`, `cursorPage(…, { extended: true })` with `extendedCursorMetaSchema`, `createValidationHook({ message: "first-issue", status, detail })` and `validationError`, `rejectCrossSite({ trusted, skip, onRefused })`, `ServiceUnavailableError`, `ValidationError`'s optional status, `uuidSchema` / `isUuid` / `uuidParams` / `idParamSchema`. Behaviour changes: a ZodError thrown from a handler is now a 400 VALIDATION_ERROR (it was a 500), the handler's own NOT_FOUND / INTERNAL_ERROR codes go through `codes`, and an empty error code is left out of the response.

## 0.1.5

### Patch Changes

- c0671ca: Cache OpenAPI document after first request, eliminating per-request rebuild cost

## 0.1.4

### Patch Changes

- 2173039: CORS belongs to the app: generated apps call Hono's `cors()` in `src/apps/http.ts`, with `corsOrigin` for exact origins and `*.` patterns, so the allowed headers and origins are theirs to change. `createApp`'s `cors` option is optional and deprecated (existing apps keep working), and the `allowOrigin` option from 0.1.3 is gone: an origin kept in the database is now just a check inside the app's `origin` function.

## 0.1.3

### Patch Changes

- 61d535a: `createApp({ cors: { allowOrigin } })`: a check for origins not in `origins`, for ones kept in the database (a game's web build address).

## 0.1.2

### Patch Changes

- 6170cca: `@tatara/http`: `rateLimit` (fixed window over any counter, 429 RATE_LIMITED with Retry-After, fails open), `clientIp`/`withClientIp` (trusted proxy hops), cursor pagination (`cursorQuerySchema`, `cursorPage`, `encodeCursor`/`decodeCursor`), CORS origin patterns (`https://*.example.com`), per-path request timeouts (504 REQUEST_TIMEOUT), and `startServer({ onServer })`. Generated apps time out requests after `REQUEST_TIMEOUT_MS`, give better-auth the caller's real address (`TRUSTED_PROXY_HOPS`), and with the cache add-on get `limitRequests`. New `tatara contracts` writes each app's OpenAPI document and TypeScript types for openapi-fetch clients (`--check` for CI). Codemod 0.11.0 `http-limits`.
- Updated dependencies [315003d]
  - @tatara/core@0.1.2

## 0.1.1

### Patch Changes

- b9ff8c7: `tatara eject <package> [--with-dependents]` copies a package's source into `src/ejected/<name>` and points the app's imports at it. After that, `tatara upgrade`, `sync` and the generators use the app's copy. Library packages now ship their `src` (without tests), so they can be ejected.
- Updated dependencies [b9ff8c7]
  - @tatara/core@0.1.1
