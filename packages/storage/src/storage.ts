/** Options for a signed download (GET) URL. */
export interface DownloadUrlOptions {
	/** default 900 */
	expiresInSeconds?: number;
	/** the `Content-Type` storage answers with */
	responseContentType?: string;
	/** the `Content-Disposition` storage answers with (see `contentDispositionFor`) */
	responseContentDisposition?: string;
}

/** Options for a signed upload (PUT) URL. */
export interface UploadUrlOptions {
	/** default 900 */
	expiresInSeconds?: number;
	/** signed into the URL: storage refuses an upload sent with any other `Content-Type` */
	contentType?: string;
	/** signed into the URL: storage refuses an upload of any other byte length */
	contentLength?: number;
}

export interface StoredObject {
	key: string;
	lastModified?: Date;
	size?: number;
}

export interface CopyOptions {
	contentType?: string;
}

/** What `stat` knows about an object without reading it. */
export interface ObjectInfo {
	size: number;
	contentType?: string;
	lastModified?: Date;
}

export interface ListPageOptions {
	/** the `cursor` of the previous page */
	cursor?: string;
	/** default 1000 (the most S3 returns per request) */
	limit?: number;
}

export interface ListPage {
	objects: StoredObject[];
	/** absent on the last page */
	cursor?: string;
}

export interface ObjectsOptions {
	/** objects fetched per request; default 1000 */
	pageSize?: number;
}

/** A byte range, both ends inclusive (as HTTP `Range: bytes=start-end`). */
export interface ByteRange {
	start?: number;
	end?: number;
}

/** A body to stream into storage. */
export type StreamBody = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

export interface PutStreamOptions {
	contentType?: string;
	/** bucket drivers upload in parts of this size; default 8 MiB (S3's minimum is 5 MiB) */
	partSize?: number;
}

/** Options for a browser form upload (S3 presigned POST, GCS v4 signed policy). */
export interface UploadFormOptions {
	/** signed into the policy: storage refuses a file sent with any other `Content-Type` */
	contentType: string;
	/** signed into the policy as `content-length-range` */
	maxBytes: number;
	/** default 1 */
	minBytes?: number;
	/** default 900 */
	expiresInSeconds?: number;
}

/**
 * A form the client POSTs as `multipart/form-data`: every `fields` entry first, then the file
 * as the last field, named `file`.
 */
export interface UploadForm {
	url: string;
	fields: Record<string, string>;
	expiresAt: Date;
}

export interface MultipartUploadOptions {
	contentType?: string;
	/** GCS: the browser origin that will send the chunks (CORS on the session URL) */
	origin?: string;
}

/**
 * A started large upload. `s3-multipart`: PUT each part to `partUrl(...)`, keep each response's
 * `ETag`, then `completeMultipartUpload`. `gcs-resumable`: PUT chunks with `Content-Range` to
 * `url`; the object exists after the last chunk (`completeMultipartUpload` checks that).
 */
export type MultipartUpload =
	| { protocol: "s3-multipart"; key: string; uploadId: string }
	| { protocol: "gcs-resumable"; key: string; uploadId: string; url: string };

export interface UploadedPart {
	/** 1-based */
	partNumber: number;
	etag: string;
}

/** Large uploads in parts, sent by the client straight to storage. */
export interface MultipartUploads {
	createMultipartUpload(key: string, options?: MultipartUploadOptions): Promise<MultipartUpload>;
	/** s3-multipart: a signed URL for one part (GCS: the session URL) */
	partUrl(
		key: string,
		uploadId: string,
		partNumber: number,
		options?: { expiresInSeconds?: number; contentLength?: number },
	): Promise<string>;
	completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<void>;
	/** frees the parts already uploaded; aborting an unknown upload succeeds */
	abortMultipartUpload(key: string, uploadId: string): Promise<void>;
}

/** Object storage used by modules: one bucket per instance, keys are relative paths. */
export interface Storage {
	put(key: string, body: Uint8Array | string, contentType?: string): Promise<void>;
	/** null when the object does not exist */
	get(key: string): Promise<Uint8Array | null>;
	/** deleting a missing object succeeds */
	delete(key: string): Promise<void>;
	/** a URL clients can fetch the object from (signed for S3 and GCS); a number is the expiry */
	url(key: string, options?: number | DownloadUrlOptions): Promise<string>;
	/** a signed URL a client can PUT the object to */
	uploadUrl(key: string, options?: UploadUrlOptions): Promise<string>;
	/**
	 * every object under `prefix`, or in the whole bucket, in memory
	 * @deprecated iterate with `objects(prefix)` (or `listObjects(storage, prefix)`), or page with `listPage`
	 */
	list(prefix?: string): Promise<StoredObject[]>;
	/** `contentType` replaces the copy's Content-Type (tatara drivers; local keeps no types) */
	copy(fromKey: string, toKey: string, options?: CopyOptions): Promise<void>;
	/** bucket drivers only: create the bucket when missing; true when it was created */
	ensureBucket?(): Promise<boolean>;

	// Optional so an app's own Storage keeps compiling; every tatara driver has them.
	/** objects under `prefix`, fetched a page at a time */
	objects?(prefix?: string, options?: ObjectsOptions): AsyncIterable<StoredObject>;
	/** one page of objects under `prefix`, for APIs that page with a cursor */
	listPage?(prefix?: string, options?: ListPageOptions): Promise<ListPage>;
	/** null when the object does not exist */
	stat?(key: string): Promise<ObjectInfo | null>;
	/** the object (or a byte range of it) as a stream; null when it does not exist */
	getStream?(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array> | null>;
	/** streams a body of unknown length into storage; bucket drivers upload it in parts */
	putStream?(key: string, body: StreamBody, options?: PutStreamOptions): Promise<{ size: number }>;
	/** bucket drivers only: a size- and type-limited browser form upload */
	uploadForm?(key: string, options: UploadFormOptions): Promise<UploadForm>;
}

/** The streaming and paging methods every tatara driver has. */
export type StreamingStorage = Storage &
	Required<Pick<Storage, "objects" | "listPage" | "stat" | "getStream" | "putStream">>;

/** A driver bound to one bucket (S3, GCS). */
export interface BucketStorage extends StreamingStorage, MultipartUploads {
	readonly bucket: string;
	ensureBucket(): Promise<boolean>;
	uploadForm(key: string, options: UploadFormOptions): Promise<UploadForm>;
}

/** Keys are relative, forward-slash paths without "..", backslashes, NUL bytes or drive prefixes. */
export function assertKey(key: string): string {
	const invalid =
		!key ||
		key.startsWith("/") ||
		key.includes("\\") ||
		key.includes("\0") ||
		/^[A-Za-z]:/.test(key) ||
		key.split("/").some((segment) => segment === ".." || segment === ".");
	if (invalid) throw new Error(`Invalid storage key "${key}"`);
	return key;
}

export const DEFAULT_URL_EXPIRY_SECONDS = 900;

export function downloadOptions(options?: number | DownloadUrlOptions): DownloadUrlOptions {
	return typeof options === "number" ? { expiresInSeconds: options } : (options ?? {});
}

export const DEFAULT_PAGE_SIZE = 1000;
export const DEFAULT_PART_SIZE = 8 * 1024 * 1024;

/** Objects under `prefix` from a page-at-a-time lister. */
export async function* pagedObjects(
	page: (prefix: string | undefined, options: ListPageOptions) => Promise<ListPage>,
	prefix: string | undefined,
	{ pageSize = DEFAULT_PAGE_SIZE }: ObjectsOptions = {},
): AsyncGenerator<StoredObject> {
	let cursor: string | undefined;
	do {
		const res = await page(prefix, { limit: pageSize, ...(cursor ? { cursor } : {}) });
		yield* res.objects;
		cursor = res.cursor;
	} while (cursor);
}

/** Every object of `objects()` in one array. */
export async function collect(objects: AsyncIterable<StoredObject>): Promise<StoredObject[]> {
	const out: StoredObject[] = [];
	for await (const o of objects) out.push(o);
	return out;
}

/** Iterates `objects()` when the driver has it, else the (deprecated) array from `list()`. */
export async function* listObjects(
	storage: Storage,
	prefix?: string,
	options?: ObjectsOptions,
): AsyncGenerator<StoredObject> {
	if (storage.objects) yield* storage.objects(prefix, options);
	else yield* await storage.list(prefix);
}

/** Uint8Array chunks of a stream body. */
export async function* chunksOf(body: StreamBody): AsyncGenerator<Uint8Array> {
	for await (const chunk of body as AsyncIterable<Uint8Array | string>)
		yield typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
}

/** Chunks regrouped into parts of exactly `size` bytes (the last may be shorter). */
export async function* partsOf(body: StreamBody, size: number): AsyncGenerator<Uint8Array> {
	let buffered: Uint8Array[] = [];
	let length = 0;
	const take = () => {
		const part = new Uint8Array(length);
		let at = 0;
		for (const b of buffered) {
			part.set(b, at);
			at += b.byteLength;
		}
		buffered = [];
		length = 0;
		return part;
	};
	for await (let chunk of chunksOf(body)) {
		while (length + chunk.byteLength >= size) {
			const room = size - length;
			buffered.push(chunk.subarray(0, room));
			length += room;
			yield take();
			chunk = chunk.subarray(room);
		}
		if (chunk.byteLength > 0) {
			buffered.push(chunk);
			length += chunk.byteLength;
		}
	}
	if (length > 0) yield take();
}

/** The HTTP `Range` header value for a byte range, or undefined for the whole object. */
export function rangeHeader(range?: ByteRange): string | undefined {
	if (!range || (range.start === undefined && range.end === undefined)) return undefined;
	return `bytes=${range.start ?? 0}-${range.end ?? ""}`;
}
