---
"@tatara/cli": minor
---

Storage apps: `STORAGE_DRIVER=gcs` (`GCS_BUCKET`, `GCS_PROJECT_ID`, `GCS_KEY_FILE`, `GCS_CREDENTIALS`; `@google-cloud/storage` is imported only for gcs and installed by the app when it uses it). The env schema requires the chosen driver's bucket; `S3_BUCKET` has no default any more. `@aws-sdk/s3-presigned-post` is added for form uploads. The `storage-uploads` codemod regenerates unchanged `src/core/storage/index.ts`, `env.ts` and `.env.example`, and lists the manual steps otherwise.
