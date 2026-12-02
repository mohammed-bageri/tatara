import {
	AbortMultipartUploadCommand,
	CompleteMultipartUploadCommand,
	CopyObjectCommand,
	CreateBucketCommand,
	CreateMultipartUploadCommand,
	DeleteObjectCommand,
	GetObjectCommand,
	HeadBucketCommand,
	HeadObjectCommand,
	ListObjectsV2Command,
	NoSuchKey,
	PutObjectCommand,
	type S3Client,
	type S3ClientConfig,
	UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
	assertKey,
	type BucketStorage,
	DEFAULT_PAGE_SIZE,
	DEFAULT_PART_SIZE,
	DEFAULT_URL_EXPIRY_SECONDS,
	downloadOptions,
	pagedObjects,
	partsOf,
	rangeHeader,
} from "./storage.ts";

export type { BucketStorage } from "./storage.ts";

export interface S3StorageOptions {
	/** the app's own S3Client, so it picks region, endpoint and credentials */
	client: S3Client;
	/**
	 * signs the URLs handed to browsers; give it a client on the public endpoint when the bucket
	 * sits behind a proxy and `client` targets an internal host (default: `client`)
	 */
	presignClient?: S3Client;
	bucket: string;
	/** create the bucket on first write (local development) */
	createBucket?: boolean;
}

/** Any S3-compatible store (AWS S3, MinIO, OCI, GCS interop, R2, RustFS locally). */
export function s3Storage({
	client,
	presignClient = client,
	bucket,
	createBucket = false,
}: S3StorageOptions): BucketStorage {
	let bucketReady: Promise<boolean> | undefined;
	const put: BucketStorage["put"] = async (key, body, contentType) => {
		if (createBucket) {
			bucketReady ??= ensureBucket(client, bucket).catch((error) => {
				bucketReady = undefined; // don't cache failed attempts
				throw error;
			});
			await bucketReady;
		}
		await client.send(
			new PutObjectCommand({
				Bucket: bucket,
				Key: assertKey(key),
				Body: body,
				ContentType: contentType,
			}),
		);
	};
	const listPage: BucketStorage["listPage"] = async (
		prefix,
		{ cursor, limit = DEFAULT_PAGE_SIZE } = {},
	) => {
		const res = await client.send(
			new ListObjectsV2Command({
				Bucket: bucket,
				...(prefix ? { Prefix: prefix } : {}),
				MaxKeys: limit,
				...(cursor ? { ContinuationToken: cursor } : {}),
			}),
		);
		const objects = (res.Contents ?? []).flatMap((obj) =>
			obj.Key ? [{ key: obj.Key, lastModified: obj.LastModified, size: obj.Size }] : [],
		);
		return res.IsTruncated && res.NextContinuationToken
			? { objects, cursor: res.NextContinuationToken }
			: { objects };
	};
	const objects: BucketStorage["objects"] = (prefix, options) =>
		pagedObjects(listPage, prefix, options);
	return {
		bucket,
		ensureBucket: () => ensureBucket(client, bucket),
		put,
		async get(key) {
			try {
				const res = await client.send(
					new GetObjectCommand({ Bucket: bucket, Key: assertKey(key) }),
				);
				return res.Body ? await res.Body.transformToByteArray() : null;
			} catch (error) {
				if (objectMissing(error)) return null;
				throw error;
			}
		},
		async getStream(key, range) {
			try {
				const Range = rangeHeader(range);
				const res = await client.send(
					new GetObjectCommand({
						Bucket: bucket,
						Key: assertKey(key),
						...(Range ? { Range } : {}),
					}),
				);
				return res.Body ? (res.Body.transformToWebStream() as ReadableStream<Uint8Array>) : null;
			} catch (error) {
				if (objectMissing(error)) return null;
				throw error;
			}
		},
		async stat(key) {
			try {
				const res = await client.send(
					new HeadObjectCommand({ Bucket: bucket, Key: assertKey(key) }),
				);
				return {
					size: res.ContentLength ?? 0,
					...(res.ContentType ? { contentType: res.ContentType } : {}),
					...(res.LastModified ? { lastModified: res.LastModified } : {}),
				};
			} catch (error) {
				if (objectMissing(error)) return null;
				throw error;
			}
		},
		async putStream(key, body, { contentType, partSize = DEFAULT_PART_SIZE } = {}) {
			assertKey(key);
			if (partSize < MIN_PART_SIZE) throw new Error("S3 parts must be at least 5 MiB");
			const parts = partsOf(body, partSize);
			const first = await parts.next();
			const head = first.done ? new Uint8Array() : first.value;
			// one part or less: a plain PUT, without the multipart round trips
			const second = head.byteLength < partSize ? undefined : await parts.next();
			if (!second || second.done) {
				await put(key, head, contentType);
				return { size: head.byteLength };
			}
			const { UploadId } = await client.send(
				new CreateMultipartUploadCommand({
					Bucket: bucket,
					Key: key,
					...(contentType ? { ContentType: contentType } : {}),
				}),
			);
			if (!UploadId) throw new Error("S3 returned no upload id");
			const done: { PartNumber: number; ETag: string }[] = [];
			let size = 0;
			try {
				const send = async (part: Uint8Array) => {
					const PartNumber = done.length + 1;
					const res = await client.send(
						new UploadPartCommand({ Bucket: bucket, Key: key, UploadId, PartNumber, Body: part }),
					);
					done.push({ PartNumber, ETag: res.ETag ?? "" });
					size += part.byteLength;
				};
				await send(head);
				await send(second.value);
				for await (const part of parts) await send(part);
				await client.send(
					new CompleteMultipartUploadCommand({
						Bucket: bucket,
						Key: key,
						UploadId,
						MultipartUpload: { Parts: done },
					}),
				);
			} catch (error) {
				await client
					.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId }))
					.catch(() => {});
				throw error;
			}
			return { size };
		},
		async delete(key) {
			await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
		},
		async url(key, options) {
			const {
				expiresInSeconds = DEFAULT_URL_EXPIRY_SECONDS,
				responseContentType,
				responseContentDisposition,
			} = downloadOptions(options);
			const command = new GetObjectCommand({
				Bucket: bucket,
				Key: assertKey(key),
				...(responseContentType ? { ResponseContentType: responseContentType } : {}),
				...(responseContentDisposition
					? { ResponseContentDisposition: responseContentDisposition }
					: {}),
			});
			return getSignedUrl(presignClient, command, { expiresIn: expiresInSeconds });
		},
		async uploadUrl(
			key,
			{ expiresInSeconds = DEFAULT_URL_EXPIRY_SECONDS, contentType, contentLength } = {},
		) {
			const command = new PutObjectCommand({
				Bucket: bucket,
				Key: assertKey(key),
				...(contentType ? { ContentType: contentType } : {}),
				...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
			});
			// the presigner leaves these headers unsigned unless named, and then storage accepts any
			const signableHeaders = new Set<string>();
			if (contentType) signableHeaders.add("content-type");
			if (contentLength !== undefined) signableHeaders.add("content-length");
			return getSignedUrl(presignClient, command, {
				expiresIn: expiresInSeconds,
				...(signableHeaders.size > 0 ? { signableHeaders } : {}),
			});
		},
		list: async (prefix) => {
			const out = [];
			for await (const o of objects(prefix)) out.push(o);
			return out;
		},
		listPage,
		objects,
		async uploadForm(
			key,
			{ contentType, maxBytes, minBytes = 1, expiresInSeconds = DEFAULT_URL_EXPIRY_SECONDS },
		) {
			const { createPresignedPost } = await import("@aws-sdk/s3-presigned-post").catch(() => {
				throw new Error("S3 upload forms need @aws-sdk/s3-presigned-post installed");
			});
			const { url, fields } = await createPresignedPost(presignClient, {
				Bucket: bucket,
				Key: assertKey(key),
				Conditions: [
					["content-length-range", minBytes, maxBytes],
					["eq", "$Content-Type", contentType],
				],
				Fields: { "Content-Type": contentType },
				Expires: expiresInSeconds,
			});
			return { url, fields, expiresAt: new Date(Date.now() + expiresInSeconds * 1000) };
		},
		async createMultipartUpload(key, { contentType } = {}) {
			const { UploadId } = await client.send(
				new CreateMultipartUploadCommand({
					Bucket: bucket,
					Key: assertKey(key),
					...(contentType ? { ContentType: contentType } : {}),
				}),
			);
			if (!UploadId) throw new Error("S3 returned no upload id");
			return { protocol: "s3-multipart", key, uploadId: UploadId };
		},
		async partUrl(
			key,
			uploadId,
			partNumber,
			{ expiresInSeconds = DEFAULT_URL_EXPIRY_SECONDS, contentLength } = {},
		) {
			if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000)
				throw new Error("S3 part numbers run from 1 to 10000");
			const command = new UploadPartCommand({
				Bucket: bucket,
				Key: assertKey(key),
				UploadId: uploadId,
				PartNumber: partNumber,
				...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
			});
			return getSignedUrl(presignClient, command, {
				expiresIn: expiresInSeconds,
				...(contentLength !== undefined ? { signableHeaders: new Set(["content-length"]) } : {}),
			});
		},
		async completeMultipartUpload(key, uploadId, parts) {
			await client.send(
				new CompleteMultipartUploadCommand({
					Bucket: bucket,
					Key: assertKey(key),
					UploadId: uploadId,
					MultipartUpload: {
						Parts: [...parts]
							.sort((a, b) => a.partNumber - b.partNumber)
							.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
					},
				}),
			);
		},
		async abortMultipartUpload(key, uploadId) {
			try {
				await client.send(
					new AbortMultipartUploadCommand({
						Bucket: bucket,
						Key: assertKey(key),
						UploadId: uploadId,
					}),
				);
			} catch (error) {
				if ((error as { name?: string }).name !== "NoSuchUpload") throw error;
			}
		},
		async copy(fromKey, toKey, { contentType } = {}) {
			const source = assertKey(fromKey).split("/").map(encodeURIComponent).join("/");
			await client.send(
				new CopyObjectCommand({
					Bucket: bucket,
					CopySource: `${bucket}/${source}`,
					Key: assertKey(toKey),
					...(contentType ? { MetadataDirective: "REPLACE", ContentType: contentType } : {}),
				}),
			);
		},
	};
}

const MIN_PART_SIZE = 5 * 1024 * 1024;

function objectMissing(error: unknown): boolean {
	const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
	return (
		error instanceof NoSuchKey ||
		e?.name === "NoSuchKey" ||
		e?.name === "NotFound" ||
		e?.$metadata?.httpStatusCode === 404
	);
}

function bucketMissing(error: unknown): boolean {
	const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
	return (
		e?.name === "NotFound" || e?.name === "NoSuchBucket" || e?.$metadata?.httpStatusCode === 404
	);
}

/** Creates the bucket when it does not exist; true when it was created. */
export async function ensureBucket(client: S3Client, bucket: string): Promise<boolean> {
	try {
		await client.send(new HeadBucketCommand({ Bucket: bucket }));
		return false;
	} catch (error) {
		// only a missing bucket is created; 403 (exists, not ours to read) and outages are thrown
		if (!bucketMissing(error)) throw error;
		await client.send(new CreateBucketCommand({ Bucket: bucket }));
		return true;
	}
}

/** `s3`: AWS S3; `minio`, `oci`: need an endpoint and path-style; `gcs`: GCS XML API with HMAC keys. */
export type S3Provider = "s3" | "minio" | "oci" | "gcs";

export interface S3ConfigOptions {
	provider?: S3Provider;
	endpoint?: string;
	/** default "us-east-1" ("auto" for gcs) */
	region?: string;
	accessKeyId?: string;
	secretAccessKey?: string;
	/** forced on for minio and oci */
	forcePathStyle?: boolean;
}

const PATH_STYLE: ReadonlySet<S3Provider> = new Set(["minio", "oci"]);

/**
 * An S3ClientConfig for a provider. Without keys the SDK's default credential chain applies.
 * Checksums are only sent when required: SDK >= 3.750 adds CRC32 params to presigned URLs by
 * default, and MinIO answers those PUTs with 404.
 */
export function s3ClientConfig({
	provider = "s3",
	endpoint,
	region,
	accessKeyId,
	secretAccessKey,
	forcePathStyle = false,
}: S3ConfigOptions = {}): S3ClientConfig {
	if (PATH_STYLE.has(provider) && !endpoint)
		throw new Error(`${provider} storage needs an endpoint (e.g. http://localhost:9000)`);
	if (Boolean(accessKeyId) !== Boolean(secretAccessKey))
		throw new Error("Set both the storage access key id and secret access key, or neither");
	const resolvedEndpoint =
		endpoint ?? (provider === "gcs" ? "https://storage.googleapis.com" : undefined);
	return {
		region: region ?? (provider === "gcs" ? "auto" : "us-east-1"),
		requestChecksumCalculation: "WHEN_REQUIRED",
		responseChecksumValidation: "WHEN_REQUIRED",
		...(resolvedEndpoint ? { endpoint: resolvedEndpoint } : {}),
		...(PATH_STYLE.has(provider) || forcePathStyle ? { forcePathStyle: true } : {}),
		...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
	};
}
