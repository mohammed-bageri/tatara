---
"@tatara/storage": minor
---

- Direct uploads: `uploadForm` (S3 presigned POST, GCS v4 signed policy) binds `content-length-range` and `Content-Type`. `createUploadForm` signs a quarantine key (`_uploads/<key>`); `finalizeUpload` checks a server-only copy (stored size against bytes read, type from magic bytes, declared type, image dimensions, SVG safety) and only then writes the key, so a re-used form cannot swap the bytes. The key is written with the validated Content-Type (`copy` takes `{ contentType }`), and text is never served as XML/HTML/SVG. SVG root detection is a linear scan.
- Large files: `createMultipartUpload`, `partUrl`, `completeMultipartUpload`, `abortMultipartUpload` (S3 multipart, GCS resumable).
- Streaming: `getStream` (with byte ranges), `putStream` (S3 multipart parts, GCS resumable), `stat`.
- Paging: `objects(prefix)` async iterator and `listPage(prefix, { cursor, limit })`; `list()` is deprecated; `listObjects(storage)` works with any `Storage`.
- Content validation: `detectFileType`, `typeMatches`, `imageDimensions`, `validateSvg` (allowlist; rejects, or drops with `sanitize`), `validateUploadContent`. Upload contexts may declare `{ key, policy }`; `keys.policy(context)`.
- `gcsClient(options)` imports `@google-cloud/storage` only when called. New optional peer: `@aws-sdk/s3-presigned-post` (for S3 `uploadForm`).
