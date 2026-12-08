import { describe, expect, it } from "vitest";
import { detectFileType, imageDimensions, typeMatches, validateUploadContent } from "./content.ts";

const bytes = (...parts: (number[] | string)[]) =>
	new Uint8Array(
		parts.flatMap((p) => (typeof p === "string" ? [...new TextEncoder().encode(p)] : p)),
	);
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16le = (n: number) => [n & 255, (n >>> 8) & 255];

const png = (width: number, height: number) =>
	bytes(
		[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
		u32be(13),
		"IHDR",
		u32be(width),
		u32be(height),
		[8, 6, 0, 0, 0],
	);
const gif = (w: number, h: number) => bytes("GIF89a", u16le(w), u16le(h), [0, 0, 0]);
const jpeg = (w: number, h: number) =>
	bytes(
		[0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0],
		[0xff, 0xc0, 0x00, 0x11, 8],
		[h >> 8, h & 255, w >> 8, w & 255],
		[3, 0, 0, 0, 0],
	);

describe("detectFileType", () => {
	it.each([
		[png(1, 1), "image/png"],
		[jpeg(1, 1), "image/jpeg"],
		[gif(1, 1), "image/gif"],
		[bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "), "image/webp"],
		[bytes("%PDF-1.7\n"), "application/pdf"],
		[
			bytes([0x50, 0x4b, 0x03, 0x04], "....[Content_Types].xml....word/document.xml"),
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		],
		[bytes([0x50, 0x4b, 0x03, 0x04], "....a.txt"), "application/zip"],
		[bytes([0, 0, 0, 0x18], "ftypmp42"), "video/mp4"],
		[bytes([0, 0, 0, 0x18], "ftypqt  "), "video/quicktime"],
		[bytes([0x1a, 0x45, 0xdf, 0xa3], "....webm"), "video/webm"],
		[bytes("ID3", [3, 0]), "audio/mpeg"],
		[bytes("MZ", [0x90, 0]), "application/x-msdownload"],
		[bytes('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'), "image/svg+xml"],
		[bytes("name,amount\nA,1\n"), "text/plain"],
	])("detects %#", (input, mime) => {
		expect(detectFileType(input)?.mime).toBe(mime);
	});

	it("knows nothing of random binary or empty files", () => {
		expect(detectFileType(bytes([0x00, 0x01, 0x02, 0x03]))).toBeNull();
		expect(detectFileType(new Uint8Array())).toBeNull();
	});

	it("matches declared types the bytes cannot tell apart", () => {
		expect(typeMatches("text/plain", "text/csv; charset=utf-8")).toBe(true);
		expect(typeMatches("application/x-cfb", "application/msword")).toBe(true);
		expect(typeMatches("image/png", "image/jpeg")).toBe(false);
		expect(typeMatches("text/plain", "text/html")).toBe(false);
	});
});

describe("imageDimensions", () => {
	it("reads PNG, GIF and JPEG headers", () => {
		expect(imageDimensions(png(640, 480))).toEqual({ width: 640, height: 480 });
		expect(imageDimensions(gif(3, 4))).toEqual({ width: 3, height: 4 });
		expect(imageDimensions(jpeg(1920, 1080))).toEqual({ width: 1920, height: 1080 });
		expect(imageDimensions(bytes("%PDF-"))).toBeNull();
	});
});

describe("validateUploadContent", () => {
	const images = { allowedTypes: ["image/png", "image/svg+xml"], maxBytes: 1000 };

	it("accepts an allowed type that matches what was declared", () => {
		expect(validateUploadContent(png(2, 2), images, { declaredType: "image/png" })).toMatchObject({
			ok: true,
			type: "image/png",
			contentType: "image/png",
			extension: "png",
		});
	});

	it("refuses by size, type, mismatch and dimensions", () => {
		expect(validateUploadContent(png(1, 1), { ...images, maxBytes: 10 })).toMatchObject({
			code: "FILE_TOO_LARGE",
		});
		expect(validateUploadContent(new Uint8Array(), images)).toMatchObject({
			code: "FILE_TOO_SMALL",
		});
		expect(validateUploadContent(bytes("%PDF-1.4"), images)).toMatchObject({
			code: "TYPE_NOT_ALLOWED",
		});
		// a PDF renamed .png and declared image/png
		expect(
			validateUploadContent(
				bytes("%PDF-1.4"),
				{ ...images, allowedTypes: ["image/png", "application/pdf"] },
				{ declaredType: "image/png" },
			),
		).toMatchObject({ code: "TYPE_MISMATCH" });
		expect(validateUploadContent(bytes([1, 2, 3, 0]), images)).toMatchObject({
			code: "UNKNOWN_TYPE",
		});
		expect(
			validateUploadContent(png(5000, 10), {
				...images,
				maxImageDimensions: { width: 4096, height: 4096 },
			}),
		).toMatchObject({ code: "IMAGE_TOO_LARGE" });
	});

	it("checks SVGs and serves them as UTF-8", () => {
		const safe = bytes('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
		expect(validateUploadContent(safe, images, { declaredType: "image/svg+xml" })).toMatchObject({
			ok: true,
			contentType: "image/svg+xml; charset=utf-8",
			width: 4,
		});
		const evil = bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
		expect(validateUploadContent(evil, images)).toMatchObject({ ok: false, code: "SVG_UNSAFE" });
		const cleaned = validateUploadContent(evil, { ...images, svg: { sanitize: true } });
		expect(cleaned.ok && new TextDecoder().decode(cleaned.sanitized)).toBe(
			'<svg xmlns="http://www.w3.org/2000/svg"></svg>',
		);
	});

	it("judges size from the full size when given only the start", () => {
		expect(validateUploadContent(png(1, 1), images, { size: 5000 })).toMatchObject({
			code: "FILE_TOO_LARGE",
		});
		expect(validateUploadContent(png(1, 1), images, { size: 900 })).toMatchObject({
			ok: true,
			size: 900,
		});
	});
});

describe("text uploads never become markup", () => {
	const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
	const xhtml = new TextEncoder().encode(
		'<x xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></x>',
	);

	it.each(["application/xml", "text/xml", "text/html", "application/xhtml+xml", "image/svg+xml"])(
		"refuses text declared as %s",
		(declared) => {
			const allowed = { allowedTypes: ["text/plain", declared], maxBytes: 1000 };
			expect(validateUploadContent(xhtml, allowed, { declaredType: declared })).toMatchObject({
				ok: false,
				code: "TYPE_MISMATCH",
			});
		},
	);

	it("serves text allowed under a markup type as text/plain", () => {
		const allowed = { allowedTypes: ["application/xml", "text/plain"], maxBytes: 1000 };
		expect(validateUploadContent(html, allowed)).toMatchObject({
			ok: true,
			type: "text/plain",
			contentType: "text/plain; charset=utf-8",
		});
		expect(
			validateUploadContent(
				html,
				{ allowedTypes: ["text/csv"], maxBytes: 1000 },
				{ declaredType: "text/csv" },
			),
		).toMatchObject({
			contentType: "text/csv; charset=utf-8",
		});
	});

	it("needs the whole file to judge text", () => {
		expect(() =>
			validateUploadContent(html, { allowedTypes: ["text/plain"], maxBytes: 1000 }, { size: 500 }),
		).toThrow(/whole file/);
	});

	it("looks for an <svg> root past the first 4 KiB", () => {
		const late = new TextEncoder().encode(
			`<!--${"x".repeat(10_000)}--><svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>`,
		);
		expect(detectFileType(late)?.mime).toBe("image/svg+xml");
		expect(
			validateUploadContent(late, { allowedTypes: ["text/plain"], maxBytes: 100_000 }),
		).toMatchObject({ ok: false, code: "TYPE_NOT_ALLOWED" });
	});
});
