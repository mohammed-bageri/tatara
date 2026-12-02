/**
 * Upload content checks on the bytes themselves: the real type from magic bytes, image
 * dimensions, and SVG safety, against a policy an upload context declares.
 */
import { looksLikeSvg, type SvgOptions, validateSvg } from "./svg.ts";

export interface DetectedType {
	/** canonical MIME type */
	mime: string;
	extension: string;
}

const ascii = (bytes: Uint8Array, at: number, text: string) =>
	[...text].every((ch, i) => bytes[at + i] === ch.charCodeAt(0));
const hex = (bytes: Uint8Array, at: number, values: number[]) =>
	values.every((v, i) => bytes[at + i] === v);

/** The first occurrence of an ASCII string in the bytes, or -1. */
function indexOfAscii(bytes: Uint8Array, text: string, from = 0): number {
	const first = text.charCodeAt(0);
	for (let i = bytes.indexOf(first, from); i !== -1; i = bytes.indexOf(first, i + 1))
		if (ascii(bytes, i, text)) return i;
	return -1;
}

const type = (mime: string, extension: string): DetectedType => ({ mime, extension });

/** A ZIP that is an Office Open XML document says so in its first entries' names. */
function zipType(bytes: Uint8Array): DetectedType {
	if (indexOfAscii(bytes, "[Content_Types].xml") !== -1) {
		if (indexOfAscii(bytes, "word/") !== -1)
			return type(
				"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				"docx",
			);
		if (indexOfAscii(bytes, "xl/") !== -1)
			return type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx");
		if (indexOfAscii(bytes, "ppt/") !== -1)
			return type(
				"application/vnd.openxmlformats-officedocument.presentationml.presentation",
				"pptx",
			);
	}
	return type("application/zip", "zip");
}

function isoMediaType(bytes: Uint8Array): DetectedType | null {
	if (!ascii(bytes, 4, "ftyp")) return null;
	const brand = String.fromCharCode(...bytes.subarray(8, 12));
	if (["avif", "avis"].includes(brand)) return type("image/avif", "avif");
	if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand))
		return type("image/heic", "heic");
	if (brand === "qt  ") return type("video/quicktime", "mov");
	if (brand === "M4V ") return type("video/x-m4v", "m4v");
	if (brand === "M4A " || brand === "M4B ") return type("audio/mp4", "m4a");
	return type("video/mp4", "mp4");
}

/** Valid UTF-8 with no control characters but tab, LF, CR and FF: text of some kind. */
function isText(bytes: Uint8Array, complete: boolean): boolean {
	// a prefix may end inside a multi-byte character
	const body = complete ? bytes : bytes.subarray(0, Math.max(0, bytes.byteLength - 3));
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters mark binary data
		return !/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text);
	} catch {
		return false;
	}
}

/**
 * The type the bytes are, from their signature; `text/plain` for any valid UTF-8 text (CSV,
 * JSON and plain text cannot be told apart by their bytes), null when unknown. `bytes` may be
 * the start of the file (64 KiB is plenty); pass `complete: false` then.
 */
export function detectFileType(bytes: Uint8Array, { complete = true } = {}): DetectedType | null {
	if (hex(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
		return type("image/png", "png");
	if (hex(bytes, 0, [0xff, 0xd8, 0xff])) return type("image/jpeg", "jpg");
	if (ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a")) return type("image/gif", "gif");
	if (ascii(bytes, 0, "RIFF")) {
		if (ascii(bytes, 8, "WEBP")) return type("image/webp", "webp");
		if (ascii(bytes, 8, "AVI ")) return type("video/x-msvideo", "avi");
		if (ascii(bytes, 8, "WAVE")) return type("audio/wav", "wav");
	}
	if (ascii(bytes, 0, "BM") && bytes.byteLength >= 26) return type("image/bmp", "bmp");
	if (hex(bytes, 0, [0x49, 0x49, 0x2a, 0x00]) || hex(bytes, 0, [0x4d, 0x4d, 0x00, 0x2a]))
		return type("image/tiff", "tiff");
	if (hex(bytes, 0, [0x00, 0x00, 0x01, 0x00])) return type("image/x-icon", "ico");
	if (ascii(bytes, 0, "%PDF-")) return type("application/pdf", "pdf");
	if (hex(bytes, 0, [0x50, 0x4b, 0x03, 0x04]) || hex(bytes, 0, [0x50, 0x4b, 0x05, 0x06]))
		return zipType(bytes);
	if (hex(bytes, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))
		return type("application/x-cfb", "cfb");
	if (ascii(bytes, 0, "Rar!\x1a\x07")) return type("application/vnd.rar", "rar");
	if (hex(bytes, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))
		return type("application/x-7z-compressed", "7z");
	if (hex(bytes, 0, [0x1f, 0x8b])) return type("application/gzip", "gz");
	const iso = isoMediaType(bytes);
	if (iso) return iso;
	if (hex(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3]))
		return indexOfAscii(bytes.subarray(0, 64), "webm") !== -1
			? type("video/webm", "webm")
			: type("video/x-matroska", "mkv");
	if (ascii(bytes, 0, "ID3") || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0))
		return type("audio/mpeg", "mp3");
	if (ascii(bytes, 0, "OggS")) return type("audio/ogg", "ogg");
	if (ascii(bytes, 0, "fLaC")) return type("audio/flac", "flac");
	if (ascii(bytes, 0, "MZ")) return type("application/x-msdownload", "exe");
	if (hex(bytes, 0, [0x7f, 0x45, 0x4c, 0x46])) return type("application/x-elf", "elf");
	if (looksLikeSvg(bytes)) return type("image/svg+xml", "svg");
	if (bytes.byteLength > 0 && isText(bytes, complete)) return type("text/plain", "txt");
	return null;
}

const baseType = (mime: string) => (mime.split(";")[0] ?? "").trim().toLowerCase();

/**
 * Text types no browser renders as a page or runs. Text detected only as "valid UTF-8" may be
 * declared as one of these and nothing else: XML, XHTML, HTML and SVG can carry script.
 */
const INERT_TEXT: readonly string[] = [
	"text/plain",
	"text/csv",
	"application/csv",
	"application/json",
	"text/markdown",
	"application/rtf",
	"text/rtf",
];

/** Declared types a detection also stands for: the bytes cannot tell these apart. */
const SAME_BYTES: Record<string, readonly string[]> = {
	"text/plain": INERT_TEXT,
	"application/x-cfb": [
		"application/msword",
		"application/vnd.ms-excel",
		"application/vnd.ms-powerpoint",
	],
	"application/zip": ["application/x-zip-compressed"],
	"video/webm": ["audio/webm"],
	"video/mp4": ["audio/mp4"],
	"audio/mp4": ["video/mp4"],
	"audio/wav": ["audio/x-wav", "audio/wave"],
	"video/x-msvideo": ["video/avi"],
	"application/vnd.rar": ["application/x-rar-compressed"],
	"image/x-icon": ["image/vnd.microsoft.icon"],
};

/** True when a file detected as `detected` may be declared (or allowed) as `declared`. */
export function typeMatches(detected: string, declared: string): boolean {
	const d = baseType(detected);
	const want = baseType(declared);
	return d === want || (SAME_BYTES[d]?.includes(want) ?? false);
}

export interface ImageDimensions {
	width: number;
	height: number;
}

function jpegDimensions(bytes: Uint8Array, view: DataView): ImageDimensions | null {
	let i = 2;
	while (i + 9 < bytes.byteLength) {
		if (bytes[i] !== 0xff) return null;
		const marker = bytes[i + 1] ?? 0;
		if (marker === 0xff) {
			i++;
			continue;
		}
		// standalone markers carry no length
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			i += 2;
			continue;
		}
		const size = view.getUint16(i + 2);
		const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
		if (frame) return { height: view.getUint16(i + 5), width: view.getUint16(i + 7) };
		i += 2 + size;
	}
	return null;
}

/**
 * Width and height from a PNG, GIF, JPEG, WebP or BMP header (JPEG: the frame header may sit
 * after large metadata, so give it the whole file); null for other types or when not found.
 */
export function imageDimensions(bytes: Uint8Array): ImageDimensions | null {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const detected = detectFileType(bytes, { complete: false })?.mime;
	if (detected === "image/png" && bytes.byteLength >= 24 && ascii(bytes, 12, "IHDR"))
		return { width: view.getUint32(16), height: view.getUint32(20) };
	if (detected === "image/gif" && bytes.byteLength >= 10)
		return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
	if (detected === "image/bmp")
		return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
	if (detected === "image/jpeg") return jpegDimensions(bytes, view);
	if (detected === "image/webp") {
		const u24 = (at: number) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
		if (ascii(bytes, 12, "VP8X") && bytes.byteLength >= 30)
			return { width: u24(24) + 1, height: u24(27) + 1 };
		if (ascii(bytes, 12, "VP8L") && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
			const bits = view.getUint32(21, true);
			return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
		}
		if (ascii(bytes, 12, "VP8 ") && bytes.byteLength >= 30 && hex(bytes, 23, [0x9d, 0x01, 0x2a]))
			return {
				width: view.getUint16(26, true) & 0x3fff,
				height: view.getUint16(28, true) & 0x3fff,
			};
	}
	return null;
}

/** What an upload context accepts, checked against the uploaded bytes. */
export interface UploadPolicy {
	/** MIME types, e.g. ["image/png", "image/jpeg", "image/svg+xml"] */
	allowedTypes: readonly string[];
	maxBytes: number;
	/** default 1 */
	minBytes?: number;
	/** images only: larger images are refused (decompression bombs, oversized pictures) */
	maxImageDimensions?: ImageDimensions;
	/** how SVGs are checked; they are always checked when allowed */
	svg?: SvgOptions;
}

export type ContentErrorCode =
	| "FILE_TOO_LARGE"
	| "FILE_TOO_SMALL"
	| "UNKNOWN_TYPE"
	| "TYPE_NOT_ALLOWED"
	| "TYPE_MISMATCH"
	| "IMAGE_TOO_LARGE"
	| "IMAGE_UNREADABLE"
	| "SVG_UNSAFE";

export type ContentResult =
	| {
			ok: true;
			/** the detected type, as the allowed type it matched */
			type: string;
			/** the Content-Type to store and serve it with (SVG: with `charset=utf-8`) */
			contentType: string;
			extension: string;
			size: number;
			width?: number;
			height?: number;
			/** set when `svg.sanitize` changed the file: store these bytes instead */
			sanitized?: Uint8Array;
	  }
	| { ok: false; code: ContentErrorCode; error: string };

export interface ContentCheckOptions {
	/** the type the client declared (and storage was signed for); must match the bytes */
	declaredType?: string;
	/** the file's full size when `bytes` is only its start; default `bytes.byteLength` */
	size?: number;
}

const fail = (code: ContentErrorCode, error: string): ContentResult => ({ ok: false, code, error });

/**
 * Checks an upload's bytes against a policy: size, the real type (from the bytes, never the
 * name), that it is allowed and matches what the client declared, image dimensions, and SVG
 * safety. `bytes` may be the start of the file, except for text and SVGs (pass all of it).
 * Text is served as an inert type (`text/plain`, CSV, JSON…) with `charset=utf-8`, never as
 * XML or HTML; serve uploads with `X-Content-Type-Options: nosniff` where you can.
 */
export function validateUploadContent(
	bytes: Uint8Array,
	policy: UploadPolicy,
	{ declaredType, size = bytes.byteLength }: ContentCheckOptions = {},
): ContentResult {
	const { allowedTypes, maxBytes, minBytes = 1, maxImageDimensions } = policy;
	if (size > maxBytes)
		return fail("FILE_TOO_LARGE", `File is ${size} bytes; the limit is ${maxBytes}`);
	if (size < minBytes)
		return fail("FILE_TOO_SMALL", `File is ${size} bytes; the minimum is ${minBytes}`);
	const detected = detectFileType(bytes, { complete: bytes.byteLength >= size });
	if (!detected) return fail("UNKNOWN_TYPE", "The file's type could not be recognised");
	const allowed = allowedTypes.find((t) => typeMatches(detected.mime, t));
	if (!allowed)
		return fail(
			"TYPE_NOT_ALLOWED",
			`The file is ${detected.mime}; allowed types: ${allowedTypes.join(", ")}`,
		);
	if (declaredType && !typeMatches(detected.mime, declaredType))
		return fail("TYPE_MISMATCH", `The file was declared ${declaredType} but is ${detected.mime}`);
	// text and SVG are judged on the whole document: an <svg> root can follow a long prolog
	if (
		(detected.mime === "text/plain" || detected.mime === "image/svg+xml") &&
		bytes.byteLength < size
	)
		throw new Error("validateUploadContent needs the whole file for text and SVG");
	let chosen = baseType(declaredType ?? allowed);
	let contentType = chosen;
	if (detected.mime === "text/plain") {
		// never pass a markup-capable type through for bytes only known to be text
		if (!INERT_TEXT.includes(chosen)) chosen = "text/plain";
		contentType = `${chosen}; charset=utf-8`;
	}
	const ok = {
		ok: true as const,
		type: chosen,
		contentType,
		extension: detected.extension,
		size,
	};

	if (detected.mime === "image/svg+xml") {
		const svg = validateSvg(bytes, policy.svg);
		if (!svg.ok) return fail("SVG_UNSAFE", `Unsafe SVG: ${svg.reason}`);
		const dims = svg.width && svg.height ? { width: svg.width, height: svg.height } : {};
		if (maxImageDimensions && tooLarge(dims, maxImageDimensions))
			return fail("IMAGE_TOO_LARGE", `The image is ${dims.width}x${dims.height}`);
		return {
			...ok,
			contentType: "image/svg+xml; charset=utf-8",
			...dims,
			...(svg.removed.length > 0 ? { sanitized: new TextEncoder().encode(svg.svg) } : {}),
		};
	}
	if (maxImageDimensions && detected.mime.startsWith("image/")) {
		const dims = imageDimensions(bytes);
		if (!dims) return fail("IMAGE_UNREADABLE", "The image's dimensions could not be read");
		if (tooLarge(dims, maxImageDimensions))
			return fail("IMAGE_TOO_LARGE", `The image is ${dims.width}x${dims.height}`);
		return { ...ok, ...dims };
	}
	return ok;
}

function tooLarge(dims: Partial<ImageDimensions>, max: ImageDimensions): boolean {
	return (dims.width ?? 0) > max.width || (dims.height ?? 0) > max.height;
}
