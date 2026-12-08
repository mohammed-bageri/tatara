# @tatara/storage

Part of [tatara](https://github.com/mohammed-bageri/tatara).

Object storage for tatara apps: one `Storage` contract with local, S3-compatible and GCS drivers,
upload keys, upload validation, and orphan reconciliation. The SDKs are optional peers:
`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` for `@tatara/storage/s3`,
`@google-cloud/storage` for `@tatara/storage/gcs`.

## The contract

```ts
interface Storage {
	put(key, body: Uint8Array | string, contentType?): Promise<void>;
	get(key): Promise<Uint8Array | null>; // null when missing
	delete(key): Promise<void>; // a missing object is success
	url(key, options?: number | { expiresInSeconds?, responseContentType?, responseContentDisposition? }): Promise<string>;
	uploadUrl(key, options?: { expiresInSeconds?, contentType?, contentLength? }): Promise<string>;
	list(prefix?): Promise<{ key; lastModified?; size? }[]>; // deprecated: use objects()
	copy(fromKey, toKey): Promise<void>;
	ensureBucket?(): Promise<boolean>; // S3 and GCS drivers
	// every tatara driver (optional on the interface, so an app's own Storage still compiles):
	objects?(prefix?, { pageSize? }): AsyncIterable<StoredObject>;
	listPage?(prefix?, { cursor?, limit? }): Promise<{ objects; cursor? }>;
	stat?(key): Promise<{ size; contentType?; lastModified? } | null>;
	getStream?(key, { start?, end? }?): Promise<ReadableStream<Uint8Array> | null>;
	putStream?(key, body: ReadableStream | AsyncIterable<Uint8Array>, { contentType?, partSize? }?): Promise<{ size }>;
	uploadForm?(key, { contentType, maxBytes, minBytes?, expiresInSeconds? }): Promise<{ url; fields; expiresAt }>;
}
```

`for await (const o of storage.objects("orgs/1/"))` lists a page at a time; `listObjects(storage, prefix)`
does the same for any `Storage`, falling back to `list()`. `putStream` sends bodies of unknown length:
S3 in multipart parts (a plain PUT when it fits in one), GCS as a resumable upload. `Readable` from
`node:stream` is an `AsyncIterable`; `Readable.fromWeb(await storage.getStream(key))` goes the other way.

One instance is one bucket. Keys are relative paths (`assertKey` rejects `..`, backslashes, NUL
and absolute paths). Public and private objects share the bucket and differ by key prefix
(`public/…`, `private/…`); the bucket policy makes the public prefix readable.

`uploadUrl` signs `contentType` and `contentLength` into the URL, so storage refuses a PUT whose
type or size differs from what the server validated. Expiries default to 900 seconds.

## Drivers

```ts
import { S3Client } from "@aws-sdk/client-s3";
import { s3ClientConfig, s3Storage } from "@tatara/storage/s3";

const config = { provider: env.STORAGE_PROVIDER, region: env.STORAGE_REGION,
	accessKeyId: env.STORAGE_ACCESS_KEY_ID, secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY };
export const storage = s3Storage({
	client: new S3Client(s3ClientConfig({ ...config, endpoint: env.STORAGE_ENDPOINT })),
	// behind a proxy: sign browser URLs against the public host
	presignClient: new S3Client(s3ClientConfig({ ...config, endpoint: env.STORAGE_PUBLIC_ENDPOINT ?? env.STORAGE_ENDPOINT })),
	bucket: env.STORAGE_BUCKET,
});
```

`s3ClientConfig` presets: `s3` (AWS; default credential chain without keys), `minio` and `oci`
(endpoint required, path-style forced), `gcs` (the GCS XML API with HMAC keys). Checksums are
sent only when required, since MinIO rejects presigned PUTs carrying the SDK's default CRC32.

```ts
import { gcsClient, gcsStorage } from "@tatara/storage/gcs";

export const storage = gcsStorage({
	// imports @google-cloud/storage only here, so apps not on GCS need not install it
	client: await gcsClient({ projectId: env.GCS_PROJECT_ID, keyFile: env.GCS_KEY_FILE, credentials: env.GCS_CREDENTIALS }),
	bucket: env.GCS_BUCKET,
});
```

The GCS driver signs v4 URLs; an upload's length is bound as a `content-length` extension header.
`localStorage(dir)` writes files under `dir` and returns `file://` URLs, for development and tests.

## Direct uploads

The S3 and GCS drivers (`BucketStorage`) let the client send files straight to storage.

- **Form uploads** (`uploadForm`; S3 presigned POST, GCS v4 signed policy): the policy carries
  `content-length-range` and the exact `Content-Type`, so storage refuses a bigger file or another
  type. The client POSTs `multipart/form-data` with every `fields` entry, then the file as `file`.
  S3 needs `@aws-sdk/s3-presigned-post` installed.
- **Large files** (`createMultipartUpload`): S3 returns `{ protocol: "s3-multipart", uploadId }`; the
  client PUTs each part (≥ 5 MiB but the last) to `partUrl(key, uploadId, n)`, keeps each `ETag`, and
  the server calls `completeMultipartUpload(key, uploadId, parts)`. GCS returns
  `{ protocol: "gcs-resumable", url }`; the client PUTs chunks with `Content-Range` to `url`, and
  `completeMultipartUpload` checks the object exists. `abortMultipartUpload` frees an unfinished one.
  Configure bucket CORS to expose `ETag` for browser multipart uploads.

Then **finalize**: the signed limits bind what the client declares, not what the bytes are, and a
signed form stays usable until it expires. So clients upload to a quarantine key
(`quarantineKey(key)`, under `_uploads/`; keep it private and expire it with a lifecycle rule), and
only `finalizeUpload` writes the real key.

```ts
import { createUploadForm, finalizeUpload, type UploadPolicy } from "@tatara/storage";

const AVATAR: UploadPolicy = {
	allowedTypes: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
	maxBytes: 2 * 1024 * 1024,
	maxImageDimensions: { width: 4096, height: 4096 },
	svg: { sanitize: false }, // the default: reject, never rewrite
};
const form = await createUploadForm(storage, key, AVATAR, { contentType: body.contentType });
// …the client POSTs to form.url (form.uploadKey), then tells the server:
const result = await finalizeUpload(storage, key, AVATAR, { declaredType: body.contentType });
if (!result.ok) throw new AppError(400, result.code, result.error); // the upload is already deleted
```

`finalizeUpload` copies the upload to a server-only key and checks that copy, so the bytes checked
are the bytes promoted, even if the client uploads again meanwhile: the stored size (an oversized
object is refused without downloading it, and the size must match the bytes read), the type from
magic bytes (allowed, and matching the declared type), image dimensions, and SVGs and text whole.
Only then is `key` written (a sanitized SVG replaces the upload) and the upload deleted. For
multipart uploads, start them on `quarantineKey(key)` too.

## Content validation

- `detectFileType(bytes)`: `{ mime, extension }` from the file signature (PNG, JPEG, GIF, WebP, BMP,
  TIFF, ICO, AVIF/HEIC, PDF, ZIP and DOCX/XLSX/PPTX, OLE, RAR, 7z, gzip, MP4/MOV, WebM/MKV, AVI, WAV,
  MP3, Ogg, FLAC, executables, SVG), `text/plain` for UTF-8 text, else null. `typeMatches(detected,
  declared)` knows which declared types the bytes cannot tell apart (CSV is `text/plain`).
- `imageDimensions(bytes)`: width and height of PNG, GIF, JPEG, WebP and BMP.
- `validateSvg(bytes, { sanitize? })`: UTF-8 only, strict XML, no DOCTYPE/entities/CDATA, and an
  allowlist of static-drawing elements, attributes and CSS (no script, foreignObject, iframe, object,
  base, meta, link, style sheets, animation, event handlers, external or `javascript:` URLs; `data:`
  only for PNG/JPEG/WebP `<image>`s). It rejects by default; `sanitize: true` drops what is not
  allowed and returns the rest (`removed` lists what went). Malformed XML is always rejected. Serve
  SVGs as `image/svg+xml; charset=utf-8` and, from a shared domain, as `attachment`.
- `validateUploadContent(bytes, policy, { declaredType?, size? })`: all of the above for a policy.
  Bytes known only to be text are served as an inert type (`text/plain`, CSV, JSON, Markdown, RTF)
  with `charset=utf-8`, never as XML, HTML or SVG. Serve uploads with `X-Content-Type-Options: nosniff`.

## Upload keys

The app declares its upload contexts as a discriminated union and the key rule for each; modules
can each contribute a handler map.

```ts
import { type UploadContextHandlers, uploadKeys } from "@tatara/storage";

type UploadContext =
	| { type: "user-avatar"; userId: string }
	| { type: "general"; category: string };

const general: UploadContextHandlers<UploadContext> = {
	general: (c, { organizationId, timestamp, safeFileName }) =>
		`private/orgs/${organizationId}/uploads/${c.category}/${timestamp}_${safeFileName}`,
};

export const keys = uploadKeys<UploadContext>({
	contexts: [general, userContexts], // or an async loader, called once
	publicPrefix: env.STORAGE_PUBLIC_PREFIX, // handlers get it as `pub`; default "public"
});
await keys.generate(orgId, { type: "general", category: "docs" }, "My CV.pdf");
```

A context can also declare what it accepts: give `{ key, policy }` instead of a bare handler, and
`keys.policy(context)` returns the `UploadPolicy` to pass to `createUploadForm` and `finalizeUpload`.

```ts
const avatars: UploadContextHandlers<UploadContext> = {
	"user-avatar": { key: (c, { pub, timestamp }) => `${pub}/avatars/${c.userId}/${timestamp}`, policy: AVATAR },
};
```

`sanitizeFileName` (used by `generate`) strips separators, NUL bytes and percent-encoded
separators, collapses whitespace and caps the name at 200 characters, keeping the extension.
`publicUrl(env.STORAGE_PUBLIC_BASE_URL, key)` gives the public URL, or null without a base URL
(fall back to `url()`). `organizationIdFromKey(key, prefixes?)` reads `orgs/{id}/` under an
optional `private/` or `public/` prefix.

## Upload validation

`validateFileUpload(fileName, mimeType, sizeBytes, constraints)` checks the extension, the MIME
type, that the two agree (`MIME_TYPE_MAP`, against an `x.png` declared as `text/html`), and size;
it returns `{ valid, error?, errorCode? }`. `buildConstraintsFromRequirement({ allowedFileTypes,
maxFileSizeMb })` derives MIME types from extensions. `contentDispositionFor(fileName, mimeType)`
gives `inline` for safe images and audio and `attachment` for everything else (SVG included),
with an ASCII fallback and the UTF-8 name.

These check what the client declares before presigning; the signed type and length make storage
hold it to that.

## Commands

`storage:check` is wired in by `tatara sync` (it needs `storage` from `#core/storage/index`): it
creates the bucket when the driver can, then puts, reads back, signs a URL for and deletes a
`_healthcheck/` object.

`storage:reconcile-orphan-objects` needs the app's object metadata, so the app adds it as its own
command file:

```ts
import { reconcileOrphanObjectsCommand } from "@tatara/storage/commands";

export default reconcileOrphanObjectsCommand({
	storage,
	objects: {
		async referencedKeys(keys) {
			const rows = await db.select({ key: fileObjects.objectKey }).from(fileObjects)
				.where(inArray(fileObjects.objectKey, [...keys]));
			return new Set(rows.map((r) => r.key));
		},
		async existingOwners(ids) {
			const rows = await db.select({ id: organization.id }).from(organization)
				.where(inArray(organization.id, [...ids]));
			return new Set(rows.map((r) => r.id));
		},
	},
	// ownerOf: (key) => organizationIdFromKey(key, ["private", env.STORAGE_PUBLIC_PREFIX]),
});
```

It lists the bucket, skips keys without an owner, and reports objects with no metadata row whose
owner is gone or that are older than `minAgeMs` (24h). `--apply` deletes only those of deleted
owners: an old object with no row under a live owner is reported, never deleted, since not every
upload path has to record a row. `findOrphanObjects` and `reconcileOrphanObjects` are the same
logic as functions.
