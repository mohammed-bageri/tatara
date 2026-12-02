/** Direct uploads: a size- and type-limited form for the client, then a check of what arrived. */
import {
	type ContentResult,
	detectFileType,
	imageDimensions,
	typeMatches,
	type UploadPolicy,
	validateUploadContent,
} from "./content.ts";
import type { Storage, UploadForm } from "./storage.ts";

export interface UploadFormRequest {
	/** the type the client says it will send; must be one the policy allows */
	contentType: string;
	/** default 900 */
	expiresInSeconds?: number;
}

/**
 * A form upload limited to the policy's size and the declared type, which must be allowed.
 * Call `finalizeUpload` once the client says it is done: the policy only binds what the client
 * declares, the bytes are checked there.
 */
export async function createUploadForm(
	storage: Storage,
	key: string,
	policy: UploadPolicy,
	{ contentType, expiresInSeconds }: UploadFormRequest,
): Promise<UploadForm> {
	if (!storage.uploadForm)
		throw new Error("This storage driver has no form uploads (use s3 or gcs)");
	if (!policy.allowedTypes.some((t) => typeMatches(contentType, t)))
		throw new Error(`Content type ${contentType} is not allowed here`);
	return storage.uploadForm(key, {
		contentType,
		maxBytes: policy.maxBytes,
		...(policy.minBytes !== undefined ? { minBytes: policy.minBytes } : {}),
		...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
	});
}

export interface FinalizeOptions {
	/** the type the upload was signed for */
	declaredType?: string;
	/** delete the object when it fails the policy; default true */
	deleteOnFailure?: boolean;
	/** bytes read to detect the type; default 64 KiB */
	sniffBytes?: number;
}

export type FinalizeResult =
	| (ContentResult & { ok: true })
	| (ContentResult & { ok: false })
	| { ok: false; code: "NOT_FOUND"; error: string };

async function readHead(storage: Storage, key: string, length: number): Promise<Uint8Array | null> {
	if (!storage.getStream) return storage.get(key);
	const stream = await storage.getStream(key, { start: 0, end: length - 1 });
	if (!stream) return null;
	const chunks: Uint8Array[] = [];
	let total = 0;
	for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
		chunks.push(chunk);
		total += chunk.byteLength;
	}
	const out = new Uint8Array(total);
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.byteLength;
	}
	return out.subarray(0, Math.min(total, length));
}

/**
 * Checks an object a client uploaded directly against the policy: its stored size, then its
 * bytes (type from the magic bytes, declared type, image dimensions, SVG safety). A failing
 * object is deleted; a sanitized SVG replaces the original.
 */
export async function finalizeUpload(
	storage: Storage,
	key: string,
	policy: UploadPolicy,
	{ declaredType, deleteOnFailure = true, sniffBytes = 64 * 1024 }: FinalizeOptions = {},
): Promise<FinalizeResult> {
	const missing = { ok: false, code: "NOT_FOUND", error: `No upload at ${key}` } as const;
	const reject = async (result: FinalizeResult) => {
		if (deleteOnFailure) await storage.delete(key);
		return result;
	};
	let size: number;
	let bytes: Uint8Array | null;
	if (storage.stat) {
		const info = await storage.stat(key);
		if (!info) return missing;
		size = info.size;
		// the stored size alone decides an oversized upload, without reading it
		if (size > policy.maxBytes)
			return reject(validateUploadContent(new Uint8Array(), policy, { size }));
		bytes = await readHead(storage, key, Math.min(size, sniffBytes));
	} else {
		bytes = await storage.get(key);
		size = bytes?.byteLength ?? 0;
	}
	if (!bytes) return missing;
	if (bytes.byteLength < size) {
		const detected = detectFileType(bytes, { complete: false })?.mime;
		const needAll =
			detected === "image/svg+xml" ||
			(policy.maxImageDimensions !== undefined &&
				detected?.startsWith("image/") &&
				!imageDimensions(bytes));
		if (needAll) bytes = (await storage.get(key)) ?? bytes;
	}
	const result = validateUploadContent(bytes, policy, {
		size,
		...(declaredType ? { declaredType } : {}),
	});
	if (!result.ok) return reject(result);
	if (result.sanitized) await storage.put(key, result.sanitized, result.contentType);
	return result;
}
