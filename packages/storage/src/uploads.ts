/**
 * Direct uploads: the client sends to a quarantine key under a size- and type-limited form,
 * then `finalizeUpload` checks a server-only copy and only then writes the final key.
 */
import {
	type ContentResult,
	detectFileType,
	imageDimensions,
	typeMatches,
	type UploadPolicy,
	validateUploadContent,
} from "./content.ts";
import type { Storage, UploadForm } from "./storage.ts";

/** Where clients upload. Keep it private (not under the public prefix) and expire it after a day. */
export const QUARANTINE_PREFIX = "_uploads/";
/** Server-only copies being checked; no client is ever signed a key here. */
const CHECKING_PREFIX = "_uploads-checking/";

/** The key a client uploads to for `key`; it only becomes `key` through `finalizeUpload`. */
export function quarantineKey(key: string, prefix = QUARANTINE_PREFIX): string {
	return `${prefix}${key}`;
}

export interface UploadFormRequest {
	/** the type the client says it will send; must be one the policy allows */
	contentType: string;
	/** default 900 */
	expiresInSeconds?: number;
	/** default `QUARANTINE_PREFIX` */
	quarantinePrefix?: string;
}

/**
 * A form upload to `quarantineKey(key)`, limited to the policy's size and the declared type,
 * which must be allowed. The client never gets to write `key` itself: call `finalizeUpload`
 * when it says it is done.
 */
export async function createUploadForm(
	storage: Storage,
	key: string,
	policy: UploadPolicy,
	{ contentType, expiresInSeconds, quarantinePrefix }: UploadFormRequest,
): Promise<UploadForm & { uploadKey: string }> {
	if (!storage.uploadForm)
		throw new Error("This storage driver has no form uploads (use s3 or gcs)");
	if (!policy.allowedTypes.some((t) => typeMatches(contentType, t)))
		throw new Error(`Content type ${contentType} is not allowed here`);
	const uploadKey = quarantineKey(key, quarantinePrefix);
	const form = await storage.uploadForm(uploadKey, {
		contentType,
		maxBytes: policy.maxBytes,
		...(policy.minBytes !== undefined ? { minBytes: policy.minBytes } : {}),
		...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
	});
	return { ...form, uploadKey };
}

export interface FinalizeOptions {
	/** the type the upload was signed for */
	declaredType?: string;
	/** delete the quarantined upload when it fails the policy; default true */
	deleteOnFailure?: boolean;
	/** bytes read to detect a binary type; default 64 KiB (text and SVG are read whole) */
	sniffBytes?: number;
	/** default `QUARANTINE_PREFIX`; as given to `createUploadForm` */
	quarantinePrefix?: string;
}

type Unread = { ok: false; code: "NOT_FOUND" | "UPLOAD_CHANGED"; error: string };

export type FinalizeResult =
	| (ContentResult & { ok: true; key: string })
	| (ContentResult & { ok: false })
	| Unread;

const missing = (key: string): Unread => ({
	ok: false,
	code: "NOT_FOUND",
	error: `No upload for ${key}`,
});
const changed: Unread = {
	ok: false,
	code: "UPLOAD_CHANGED",
	error: "The upload changed while it was checked",
};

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
	return out;
}

/** Checks one object; the size must agree with the bytes actually read. */
async function check(
	storage: Storage,
	key: string,
	policy: UploadPolicy,
	declaredType: string | undefined,
	sniffBytes: number,
): Promise<{ result: ContentResult | Unread; whole?: Uint8Array }> {
	const read = await inspect(storage, key, policy, declaredType, sniffBytes);
	if ("result" in read) return read;
	const { bytes, size, options } = read;
	const result = validateUploadContent(bytes, policy, { ...options, size });
	return bytes.byteLength === size ? { result, whole: bytes } : { result };
}

async function inspect(
	storage: Storage,
	key: string,
	policy: UploadPolicy,
	declaredType: string | undefined,
	sniffBytes: number,
): Promise<
	| { result: ContentResult | Unread }
	| { bytes: Uint8Array; size: number; options: { declaredType?: string } }
> {
	const options = declaredType ? { declaredType } : {};
	let size: number;
	let bytes: Uint8Array | null;
	if (storage.stat) {
		const info = await storage.stat(key);
		if (!info) return { result: missing(key) };
		size = info.size;
		// the stored size alone decides an oversized upload, without reading it
		if (size > policy.maxBytes)
			return { result: validateUploadContent(new Uint8Array(), policy, { size }) };
		bytes = await readHead(storage, key, Math.min(size, sniffBytes));
		if (!bytes) return { result: missing(key) };
		if (bytes.byteLength !== Math.min(size, sniffBytes)) return { result: changed };
	} else {
		bytes = await storage.get(key);
		if (!bytes) return { result: missing(key) };
		size = bytes.byteLength;
	}
	if (bytes.byteLength < size) {
		const detected = detectFileType(bytes, { complete: false })?.mime;
		const needAll =
			detected === "text/plain" ||
			detected === "image/svg+xml" ||
			(policy.maxImageDimensions !== undefined &&
				detected?.startsWith("image/") &&
				!imageDimensions(bytes));
		if (needAll) {
			const whole = await storage.get(key);
			if (!whole) return { result: missing(key) };
			if (whole.byteLength !== size) return { result: changed };
			bytes = whole;
		}
	}
	return { bytes, size, options };
}

/** Copies with the validated type, and refuses a driver that kept another one. */
async function promoteCopy(storage: Storage, from: string, to: string, contentType: string) {
	await storage.copy(from, to, { contentType });
	const stored = (await storage.stat?.(to))?.contentType;
	if (stored !== undefined && stored.toLowerCase() !== contentType.toLowerCase()) {
		await storage.delete(to);
		throw new Error(
			`Storage kept Content-Type ${stored} for ${to}; its copy() must apply contentType`,
		);
	}
}

/**
 * Promotes a direct upload: copies `quarantineKey(key)` to a server-only key, checks that copy
 * against the policy (stored size, type from the magic bytes, declared type, image dimensions,
 * SVG safety) and only then writes `key`. Re-using the upload form afterwards changes nothing:
 * the client can only ever write the quarantine key. A sanitized SVG is what lands at `key`.
 */
export async function finalizeUpload(
	storage: Storage,
	key: string,
	policy: UploadPolicy,
	{
		declaredType,
		deleteOnFailure = true,
		sniffBytes = 64 * 1024,
		quarantinePrefix,
	}: FinalizeOptions = {},
): Promise<FinalizeResult> {
	const upload = quarantineKey(key, quarantinePrefix);
	const present = storage.stat ? await storage.stat(upload) : await storage.get(upload);
	if (!present) return missing(key);
	// check a copy the client cannot write, so the bytes checked are the bytes promoted
	const checking = `${CHECKING_PREFIX}${crypto.randomUUID()}`;
	await storage.copy(upload, checking);
	try {
		const { result, whole } = await check(storage, checking, policy, declaredType, sniffBytes);
		if (!result.ok) {
			if (deleteOnFailure) await storage.delete(upload);
			return result;
		}
		// the key is written with the validated type, never the one the client sent
		const body = result.sanitized ?? whole;
		if (body) await storage.put(key, body, result.contentType);
		else await promoteCopy(storage, checking, key, result.contentType);
		await storage.delete(upload);
		return { ...result, key };
	} finally {
		await storage.delete(checking);
	}
}
