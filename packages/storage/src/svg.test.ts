import { describe, expect, it } from "vitest";
import { looksLikeSvg, validateSvg } from "./svg.ts";

const svg = (body: string, attrs = 'width="10" height="20"') =>
	`<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const bytes = (s: string) => new TextEncoder().encode(s);

describe("validateSvg", () => {
	it("accepts static drawing and reads its size", () => {
		const result = validateSvg(
			bytes(
				`<?xml version="1.0" encoding="UTF-8"?>${svg('<rect x="1" fill="url(#g)" style="fill: red; opacity: .5"/>')}`,
			),
		);
		expect(result).toMatchObject({ ok: true, width: 10, height: 20, removed: [] });
		expect(validateSvg(svg("", 'viewBox="0 0 30.5 40"'))).toMatchObject({ width: 31, height: 40 });
		const unsized = validateSvg(svg("", ""));
		expect(unsized.ok && unsized.width).toBeUndefined();
	});

	it.each([
		["script", svg("<script>alert(1)</script>")],
		["foreignObject", svg("<foreignObject><div/></foreignObject>")],
		["iframe", svg("<iframe/>")],
		["object", svg("<object/>")],
		["base", svg("<base/>")],
		["meta", svg("<meta/>")],
		["link", svg("<link/>")],
		["style element", svg("<style>*{}</style>")],
		["animation", svg('<set attributeName="href" to="javascript:alert(1)"/>')],
		["event handler", svg('<rect onclick="alert(1)"/>')],
		["javascript href", svg('<a href="javascript:alert(1)"><rect/></a>')],
		["javascript use", svg('<use href="javascript:alert(1)"/>')],
		["external use", svg('<use href="https://evil.example/x.svg#a"/>')],
		[
			"xlink data",
			svg(
				'<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="data:image/svg+xml;base64,AA"/>',
			),
		],
		["svg data image", svg('<image href="data:image/svg+xml;base64,PHN2Zz4="/>')],
		["external image", svg('<image href="https://x.example/a.png"/>')],
		["url() to a host", svg('<rect fill="url(https://x.example/a)"/>')],
		["css expression", svg('<rect style="fill: expression(alert(1))"/>')],
		["css escape", svg('<rect style="fill: \\75 rl(x)"/>')],
		["@import", svg('<rect style="fill: red; @import x"/>')],
		["DOCTYPE", `<!DOCTYPE svg [<!ENTITY x "y">]>${svg("")}`],
		["CDATA", svg("<![CDATA[x]]>")],
		["undeclared entity", svg("<text>&nbsp;</text>")],
		[
			"foreign namespace",
			'<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:p/></svg>',
		],
		["unquoted attribute", svg("<rect x=1/>")],
		["mismatched tag", svg("<g></rect>")],
		["unclosed", '<svg xmlns="http://www.w3.org/2000/svg"><g>'],
		["second root", `${svg("")}<svg/>`],
		["processing instruction", svg('<?xml-stylesheet href="x"?>')],
		["non-UTF-8 declaration", `<?xml version="1.0" encoding="ISO-8859-1"?>${svg("")}`],
	])("rejects %s", (_name, source) => {
		expect(validateSvg(bytes(source))).toMatchObject({ ok: false, code: "SVG_UNSAFE" });
	});

	it("enforces UTF-8 bytes", () => {
		expect(validateSvg(new Uint8Array([0xff, 0xfe, 0x3c, 0x00]))).toMatchObject({
			ok: false,
			code: "SVG_UNSAFE",
		});
		const latin1 = new Uint8Array([...bytes(svg("<text>")), 0xe9, ...bytes("</text></svg>")]);
		expect(validateSvg(latin1)).toMatchObject({ ok: false, reason: "not valid UTF-8" });
		expect(validateSvg(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(svg(""))]))).toMatchObject({
			ok: true,
		});
	});

	it("says NOT_SVG for something else", () => {
		expect(validateSvg(bytes("<html><script/></html>"))).toMatchObject({
			ok: false,
			code: "NOT_SVG",
		});
	});

	it("sanitize drops what is not allowed, keeps the rest, and still rejects malformed XML", () => {
		const result = validateSvg(
			svg(
				'<script>alert(1)</script><g onload="x()" fill="red"><rect style="fill: blue; behavior: url(x)" x="1"/></g><foreignObject><p>hi</p></foreignObject>',
			),
			{ sanitize: true },
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.svg).toBe(
			'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="20"><g fill="red"><rect style="fill: blue" x="1"/></g></svg>',
		);
		expect(result.removed).toEqual([
			"<script> element",
			"onload attribute on <g>",
			"style property behavior in style on <rect>",
			"<foreignObject> element",
		]);
		// the sanitized output passes the strict check
		expect(validateSvg(result.svg)).toMatchObject({ ok: true, removed: [] });
		expect(validateSvg(svg("<g>"), { sanitize: true })).toMatchObject({ ok: false });
		expect(validateSvg(`<!DOCTYPE svg>${svg("")}`, { sanitize: true })).toMatchObject({
			ok: false,
		});
	});

	it("re-escapes attribute values it writes back", () => {
		const result = validateSvg(svg('<text font-family="a &amp; &quot;b&lt;" onclick="x"/>'), {
			sanitize: true,
		});
		expect(result.ok && result.svg).toContain('font-family="a &amp; &quot;b&lt;"');
	});
});

describe("validateSvg on pathological input", () => {
	const quick = (input: string) => {
		const started = performance.now();
		validateSvg(input);
		looksLikeSvg(new TextEncoder().encode(input));
		return performance.now() - started;
	};

	it.each([
		["an unterminated prolog of comments", `${"<!--a-->".repeat(50_000)}<!--`],
		["nested processing instructions", `${"<?a ".repeat(100_000)}`],
		["a DOCTYPE without end", `<!DOCTYPE svg [${"<!ENTITY a 'b'>".repeat(50_000)}`],
		[
			"a long function-name run",
			`<svg xmlns="http://www.w3.org/2000/svg"><rect fill="${"a".repeat(300_000)}("/></svg>`,
		],
		[
			"many url( without a close",
			`<svg xmlns="http://www.w3.org/2000/svg"><rect fill="${"url(".repeat(100_000)}"/></svg>`,
		],
		["a huge XML declaration", `<?xml version="1.0"${" ".repeat(300_000)}x?><svg/>`],
	])("finishes quickly on %s", (_name, input) => {
		expect(quick(input)).toBeLessThan(1000);
	});
});
