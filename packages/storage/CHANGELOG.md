# @tatara/storage

## 0.5.0

### Minor Changes

- 79bbb32: Require `@google-cloud/storage@^9`.

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.4.0

### Minor Changes

- 63f12a9: - Direct uploads: `uploadForm` (S3 presigned POST, GCS v4 signed policy) binds `content-length-range` and `Content-Type`. `createUploadForm` signs a quarantine key (`_uploads/<key>`); `finalizeUpload` checks a server-only copy (stored size against bytes read, type from magic bytes, declared type, image dimensions, SVG safety) and only then writes the key, so a re-used form cannot swap the bytes. The key is written with the validated Content-Type (`copy` takes `{ contentType }`), and text is never served as XML/HTML/SVG. SVG root detection is a linear scan.
  - Large files: `createMultipartUpload`, `partUrl`, `completeMultipartUpload`, `abortMultipartUpload` (S3 multipart, GCS resumable).
  - Streaming: `getStream` (with byte ranges), `putStream` (S3 multipart parts, GCS resumable), `stat`.
  - Paging: `objects(prefix)` async iterator and `listPage(prefix, { cursor, limit })`; `list()` is deprecated; `listObjects(storage)` works with any `Storage`.
  - Content validation: `detectFileType`, `typeMatches`, `imageDimensions`, `validateSvg` (allowlist; rejects, or drops with `sanitize`), `validateUploadContent`. Upload contexts may declare `{ key, policy }`; `keys.policy(context)`.
  - `gcsClient(options)` imports `@google-cloud/storage` only when called. New optional peer: `@aws-sdk/s3-presigned-post` (for S3 `uploadForm`).

### Patch Changes

- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.3.3

### Patch Changes

- 5f72525: Local driver `list(prefix)` walks only the prefix's directory and skips files and folders a concurrent delete removes mid-walk, instead of failing with ENOENT.

## 0.3.2

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.
- Updated dependencies [9b9ac7f]
  - @tatara/core@0.2.1

## 0.3.1

### Patch Changes

- Updated dependencies [1882c35]
  - @tatara/core@0.2.0

## 0.3.0

### Minor Changes

- cc4e9e4: `Storage` gains `uploadUrl(key, { contentType, contentLength, expiresInSeconds })` (signed PUT bound to the declared type and length), `url(key, { responseContentType, responseContentDisposition, expiresInSeconds })` (a bare number still works), `list(prefix)`, `copy(from, to)` and an optional `ensureBucket()`; `delete` of a missing object succeeds. New: a native GCS driver (`@tatara/storage/gcs`, `@google-cloud/storage` as an optional peer), `s3ClientConfig({ provider: "s3" | "minio" | "oci" | "gcs", ... })` presets, `presignClient` for a public signing endpoint, `uploadKeys` over app-declared upload contexts, `sanitizeFileName`, `publicUrl`, `organizationIdFromKey`, upload validation (`validateFileUpload`, `MIME_TYPE_MAP`, `contentDispositionFor`, ...), and orphan reconciliation over an app's `StorageObjectStore` (`findOrphanObjects`, `reconcileOrphanObjects`, `reconcileOrphanObjectsCommand`). `storage:check` now also signs a URL, cleans up on failure, and needs only `storage` from the app.

## 0.2.0

### Minor Changes

- fd669b1: Generated apps are smaller:
  - tatara's own wiring tests no longer go into apps; the e2e matrix runs them.
  - `@tatara/authz` ships the Prisma and Drizzle stores (`prismaAuthzStore(db)`, `drizzleAuthzStore(db, tables)`).
  - The db, authz, email, storage and jobs commands and seeds come from their packages. Packages declare them in a `"tatara"` field, and `tatara sync` wires them into `src/generated`. An app's own command with the same name wins.
  
  `tatara upgrade` now bumps every `@tatara/*` dependency to this CLI's version and installs before syncing. The 0.9.0 codemods remove the copies that are no longer needed.
