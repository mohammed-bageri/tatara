# @tatara/keycloak

## 0.3.2

### Patch Changes

- Updated dependencies [14581b9]
- Updated dependencies [14581b9]
  - @tatara/auth@0.10.0

## 0.3.1

### Patch Changes

- Updated dependencies [79bbb32]
- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0
  - @tatara/auth@0.9.0

## 0.3.0

### Minor Changes

- b5d3ce1: Add `keycloakDirectory()` and the `keycloakSignIn()` better-auth plugin: only people with an enabled user in the Keycloak realm can sign in (with Google or any other method), matched by email, and their realm roles become the user's `role` on every sign-in. Keycloak is reached from the server only, through the admin API with a service-account client.

## 0.2.0

### Minor Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.

### Patch Changes

- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/auth@0.8.0
  - @tatara/core@0.2.3

## 0.1.8

### Patch Changes

- Updated dependencies [d62c8a1]
  - @tatara/auth@0.7.0

## 0.1.7

### Patch Changes

- Updated dependencies [a15c818]
  - @tatara/auth@0.6.0

## 0.1.6

### Patch Changes

- Updated dependencies [617cd51]
  - @tatara/auth@0.5.0

## 0.1.5

### Patch Changes

- Updated dependencies [7f7c89f]
  - @tatara/auth@0.4.0

## 0.1.4

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.
- Updated dependencies [9b9ac7f]
  - @tatara/auth@0.3.1
  - @tatara/core@0.2.1

## 0.1.3

### Patch Changes

- Updated dependencies [22e28a7]
- Updated dependencies [1882c35]
  - @tatara/auth@0.3.0
  - @tatara/core@0.2.0

## 0.1.2

### Patch Changes

- b0727b7: The app owns its auth. Generated apps keep auth in `src/modules/users` (built with `createAuthInstance`), compose HTTP in `src/apps/http.ts`, and with the admin add-on get a `staff` module with its own better-auth. Requests name their org (`requireOrg()`, `x-org-id`); a Keycloak token's `organization` claim decides which orgs its user may act in; authz has no default org, so single-tenant apps set `singleTenant`. `tatara upgrade` moves existing apps (codemod 0.10.0). The MySQL test reset deletes rows instead of truncating.
- Updated dependencies [b0727b7]
  - @tatara/auth@0.2.0

## 0.1.1

### Patch Changes

- b9ff8c7: `tatara eject <package> [--with-dependents]` copies a package's source into `src/ejected/<name>` and points the app's imports at it. After that, `tatara upgrade`, `sync` and the generators use the app's copy. Library packages now ship their `src` (without tests), so they can be ejected.
- Updated dependencies [b9ff8c7]
  - @tatara/core@0.1.1
  - @tatara/auth@0.1.1
