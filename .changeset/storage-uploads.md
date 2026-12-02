---
"@tatara/storage": minor
---

- Direct uploads: `uploadForm` (S3 presigned POST, GCS v4 signed policy) binds `content-length-range` and `Content-Type`; `createUploadForm` and `finalizeUpload` check a policy, and finalize verifies the stored object (size, type from magic bytes, image dimensions, SVG safety), deleting what fails.
- Large files: `createMultipartUpload`, `partUrl`, `completeMultipartUpload`, `abortMultipartUpload` (S3 multipart, GCS resumable).
- Streaming: `getStream` (with byte ranges), `putStream` (S3 multipart parts, GCS resumable), `stat`.
- Paging: `objects(prefix)` async iterator and `listPage(prefix, { cursor, limit })`; `list()` is deprecated; `listObjects(storage)` works with any `Storage`.
- Content validation: `detectFileType`, `typeMatches`, `imageDimensions`, `validateSvg` (allowlist; rejects, or drops with `sanitize`), `validateUploadContent`. Upload contexts may declare `{ key, policy }`; `keys.policy(context)`.
- `gcsClient(options)` imports `@google-cloud/storage` only when called. New optional peer: `@aws-sdk/s3-presigned-post` (for S3 `uploadForm`).
