import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type {
	Storage as GcsClient,
	StorageOptions as GcsClientOptions,
} from "@google-cloud/storage";
import {
	assertKey,
	type BucketStorage,
	chunksOf,
	DEFAULT_PAGE_SIZE,
	DEFAULT_PART_SIZE,
	DEFAULT_URL_EXPIRY_SECONDS,
	downloadOptions,
	type ObjectInfo,
	pagedObjects,
} from "./storage.ts";

export type { BucketStorage } from "./storage.ts";

export interface GcsStorageOptions {
	/** the app's own `new Storage(...)` from @google-cloud/storage */
	client: GcsClient;
	bucket: string;
	/** create the bucket on first write (local development) */
	createBucket?: boolean;
}

const notFound = (error: unknown) => (error as { code?: number }).code === 404;

/** Google Cloud Storage through its native SDK (service-account credentials, v4 signing). */
export function gcsStorage({
	client,
	bucket,
	createBucket = false,
}: GcsStorageOptions): BucketStorage {
	const files = client.bucket(bucket);
	const file = (key: string) => files.file(assertKey(key));
	const ensure = async () => {
		const [exists] = await files.exists();
		if (exists) return false;
		await files.create();
		return true;
	};
	let bucketReady: Promise<boolean> | undefined;
	/** an upload id comes back from the client: only a session URL on the GCS API host is one */
	const session = (uploadId: string) => {
		let url: URL;
		try {
			url = new URL(uploadId);
		} catch {
			throw new Error("Invalid GCS upload id");
		}
		if (url.origin !== new URL(client.apiEndpoint).origin) throw new Error("Invalid GCS upload id");
		return url.href;
	};
	const stat = async (key: string): Promise<ObjectInfo | null> => {
		try {
			const [meta] = await file(key).getMetadata();
			return {
				size: Number(meta.size ?? 0),
				...(meta.contentType ? { contentType: meta.contentType } : {}),
				...(meta.updated ? { lastModified: new Date(meta.updated) } : {}),
			};
		} catch (error) {
			if (notFound(error)) return null;
			throw error;
		}
	};
	const listPage: BucketStorage["listPage"] = async (
		prefix,
		{ cursor, limit = DEFAULT_PAGE_SIZE } = {},
	) => {
		const [found, next] = await files.getFiles({
			...(prefix ? { prefix } : {}),
			maxResults: limit,
			autoPaginate: false,
			...(cursor ? { pageToken: cursor } : {}),
		});
		const objects = found.map((f) => {
			const { updated, size } = f.metadata;
			return {
				key: f.name,
				...(updated ? { lastModified: new Date(updated) } : {}),
				...(size !== undefined ? { size: Number(size) } : {}),
			};
		});
		const token = (next as { pageToken?: string } | null | undefined)?.pageToken;
		return token ? { objects, cursor: token } : { objects };
	};
	const objects: BucketStorage["objects"] = (prefix, options) =>
		pagedObjects(listPage, prefix, options);
	return {
		bucket,
		ensureBucket: ensure,
		async put(key, body, contentType) {
			if (createBucket) {
				bucketReady ??= ensure().catch((error) => {
					bucketReady = undefined; // don't cache failed attempts
					throw error;
				});
				await bucketReady;
			}
			await file(key).save(typeof body === "string" ? body : Buffer.from(body), {
				...(contentType ? { contentType } : {}),
				resumable: false,
			});
		},
		async get(key) {
			try {
				const [contents] = await file(key).download();
				return new Uint8Array(contents);
			} catch (error) {
				if (notFound(error)) return null;
				throw error;
			}
		},
		async delete(key) {
			await file(key).delete({ ignoreNotFound: true });
		},
		async url(key, options) {
			const {
				expiresInSeconds = DEFAULT_URL_EXPIRY_SECONDS,
				responseContentType,
				responseContentDisposition,
			} = downloadOptions(options);
			const [url] = await file(key).getSignedUrl({
				version: "v4",
				action: "read",
				expires: Date.now() + expiresInSeconds * 1000,
				...(responseContentType ? { responseType: responseContentType } : {}),
				...(responseContentDisposition ? { responseDisposition: responseContentDisposition } : {}),
			});
			return url;
		},
		async uploadUrl(
			key,
			{ expiresInSeconds = DEFAULT_URL_EXPIRY_SECONDS, contentType, contentLength } = {},
		) {
			const [url] = await file(key).getSignedUrl({
				version: "v4",
				action: "write",
				expires: Date.now() + expiresInSeconds * 1000,
				...(contentType ? { contentType } : {}),
				// v4 signs extension headers canonically, so GCS refuses a PUT of any other length
				...(contentLength !== undefined
					? { extensionHeaders: { "content-length": contentLength } }
					: {}),
			});
			return url;
		},
		list: async (prefix) => {
			const out = [];
			for await (const o of objects(prefix)) out.push(o);
			return out;
		},
		listPage,
		objects,
		stat,
		async getStream(key, range) {
			// the read stream fails only once read, so look first: a missing object is null
			if (!(await stat(key))) return null;
			const stream = file(key).createReadStream({
				...(range?.start !== undefined ? { start: range.start } : {}),
				...(range?.end !== undefined ? { end: range.end } : {}),
			});
			return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
		},
		async putStream(key, body, { contentType, partSize = DEFAULT_PART_SIZE } = {}) {
			let size = 0;
			const count = new Transform({
				transform(chunk: Uint8Array, _encoding, done) {
					size += chunk.byteLength;
					done(null, chunk);
				},
			});
			await pipeline(
				Readable.from(chunksOf(body)),
				count,
				file(key).createWriteStream({
					resumable: true,
					chunkSize: partSize,
					...(contentType ? { contentType } : {}),
				}),
			);
			return { size };
		},
		async uploadForm(
			key,
			{ contentType, maxBytes, minBytes = 1, expiresInSeconds = DEFAULT_URL_EXPIRY_SECONDS },
		) {
			const expires = Date.now() + expiresInSeconds * 1000;
			const [policy] = await file(key).generateSignedPostPolicyV4({
				expires,
				conditions: [
					["content-length-range", minBytes, maxBytes],
					["eq", "$Content-Type", contentType],
				],
				fields: { "Content-Type": contentType },
			});
			return { url: policy.url, fields: { ...policy.fields }, expiresAt: new Date(expires) };
		},
		async createMultipartUpload(key, { contentType, origin } = {}) {
			const [url] = await file(key).createResumableUpload({
				...(contentType ? { metadata: { contentType } } : {}),
				...(origin ? { origin } : {}),
			});
			return { protocol: "gcs-resumable", key, uploadId: url, url };
		},
		async partUrl(key, uploadId) {
			assertKey(key);
			return session(uploadId);
		},
		async completeMultipartUpload(key) {
			// the last chunk finishes a resumable upload; this only checks it did
			if (!(await stat(key))) throw new Error(`Upload of "${key}" is not complete`);
		},
		async abortMultipartUpload(key, uploadId) {
			assertKey(key);
			// GCS answers a cancelled session with 499
			const res = await fetch(session(uploadId), { method: "DELETE" });
			if (!res.ok && res.status !== 499 && res.status !== 404)
				throw new Error(`Could not abort the upload of "${key}": ${res.status}`);
		},
		async copy(fromKey, toKey, { contentType } = {}) {
			if (contentType) await file(fromKey).copy(file(toKey), { contentType });
			else await file(fromKey).copy(file(toKey));
		},
	};
}

export interface GcsCredentialsOptions {
	projectId?: string;
	/** path to a service-account JSON file */
	keyFile?: string;
	/** a service-account JSON string (wins over nothing, loses to keyFile) */
	credentials?: string;
}

/** Options for `new Storage(...)`; without a key file or credentials ADC applies. */
export function gcsClientOptions({
	projectId,
	keyFile,
	credentials,
}: GcsCredentialsOptions): GcsClientOptions {
	const options: GcsClientOptions = projectId ? { projectId } : {};
	if (keyFile) return { ...options, keyFilename: keyFile };
	if (credentials) {
		try {
			return { ...options, credentials: JSON.parse(credentials) };
		} catch {
			throw new Error("GCS credentials are not valid JSON");
		}
	}
	return options;
}

/**
 * A `new Storage(...)` from @google-cloud/storage, imported only when called: apps that never use
 * GCS need not install the SDK.
 */
export async function gcsClient(options: GcsCredentialsOptions = {}): Promise<GcsClient> {
	const sdk = await import("@google-cloud/storage").catch(() => {
		throw new Error("STORAGE_DRIVER=gcs needs @google-cloud/storage installed");
	});
	return new sdk.Storage(gcsClientOptions(options));
}
