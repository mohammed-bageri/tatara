/**
 * SVG upload checks: an allowlist of static-drawing elements, attributes and CSS values, read
 * as strict XML from UTF-8 bytes. Rejects by default; `sanitize` drops what is not allowed.
 */

export type SvgErrorCode = "NOT_SVG" | "SVG_UNSAFE";

export interface SvgOptions {
	/** drop disallowed elements (with their content), attributes and style declarations instead of rejecting; malformed XML is still rejected */
	sanitize?: boolean;
}

export type SvgResult =
	| {
			ok: true;
			/** the checked document; with `sanitize`, what is left after dropping */
			svg: string;
			/** from width/height (user units or px), else the viewBox; undefined when neither says */
			width?: number;
			height?: number;
			/** what `sanitize` dropped, e.g. `<script> element`; empty when nothing was */
			removed: string[];
	  }
	| { ok: false; code: SvgErrorCode; reason: string };

class SvgRejected extends Error {
	readonly code: SvgErrorCode;
	constructor(code: SvgErrorCode, reason: string) {
		super(reason);
		this.code = code;
	}
}

function unsafe(why: string): never {
	throw new SvgRejected("SVG_UNSAFE", why);
}

function unsupported(): never {
	throw new SvgRejected("NOT_SVG", "the root element is not <svg>");
}

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

const FILTER_PRIMITIVES = [
	"feBlend",
	"feColorMatrix",
	"feComponentTransfer",
	"feComposite",
	"feConvolveMatrix",
	"feDiffuseLighting",
	"feDisplacementMap",
	"feDistantLight",
	"feDropShadow",
	"feFlood",
	"feFuncA",
	"feFuncB",
	"feFuncG",
	"feFuncR",
	"feGaussianBlur",
	"feMerge",
	"feMergeNode",
	"feMorphology",
	"feOffset",
	"fePointLight",
	"feSpecularLighting",
	"feSpotLight",
	"feTile",
	"feTurbulence",
];

/** Static drawing only: no links, animation, script, style sheets, fonts or embedded documents. */
const ELEMENTS = new Set([
	"svg",
	"g",
	"defs",
	"symbol",
	"use",
	"title",
	"desc",
	"path",
	"rect",
	"circle",
	"ellipse",
	"line",
	"polyline",
	"polygon",
	"text",
	"tspan",
	"linearGradient",
	"radialGradient",
	"stop",
	"clipPath",
	"mask",
	"pattern",
	"filter",
	"image",
	...FILTER_PRIMITIVES,
]);

/** Presentation properties allowed in `style=` (and, with the rest below, as attributes). */
const STYLE_PROPERTIES = new Set([
	"fill",
	"stroke",
	"stroke-width",
	"opacity",
	"fill-opacity",
	"stroke-opacity",
	"fill-rule",
	"clip-rule",
	"stroke-linecap",
	"stroke-linejoin",
	"stroke-miterlimit",
	"font-family",
	"font-size",
	"font-weight",
	"letter-spacing",
	"text-anchor",
	"display",
	"visibility",
	"stop-color",
	"stop-opacity",
	"transform",
]);

const ATTRIBUTES = new Set([
	...STYLE_PROPERTIES,
	"style",
	"id",
	"class",
	"version",
	"viewBox",
	"preserveAspectRatio",
	"width",
	"height",
	"x",
	"y",
	"x1",
	"y1",
	"x2",
	"y2",
	"cx",
	"cy",
	"r",
	"rx",
	"ry",
	"fx",
	"fy",
	"fr",
	"d",
	"points",
	"pathLength",
	"href",
	"stroke-dasharray",
	"stroke-dashoffset",
	"clip-path",
	"mask",
	"filter",
	"color",
	"overflow",
	"font-style",
	"word-spacing",
	"dominant-baseline",
	"alignment-baseline",
	"baseline-shift",
	"text-decoration",
	"paint-order",
	"vector-effect",
	"shape-rendering",
	"color-interpolation",
	"color-interpolation-filters",
	"flood-color",
	"flood-opacity",
	"lighting-color",
	"dx",
	"dy",
	"rotate",
	"textLength",
	"lengthAdjust",
	"offset",
	"gradientUnits",
	"gradientTransform",
	"spreadMethod",
	"patternUnits",
	"patternContentUnits",
	"patternTransform",
	"clipPathUnits",
	"maskUnits",
	"maskContentUnits",
	"filterUnits",
	"primitiveUnits",
	"in",
	"in2",
	"result",
	"stdDeviation",
	"mode",
	"operator",
	"k1",
	"k2",
	"k3",
	"k4",
	"type",
	"values",
	"tableValues",
	"slope",
	"intercept",
	"amplitude",
	"exponent",
	"scale",
	"xChannelSelector",
	"yChannelSelector",
	"radius",
	"order",
	"kernelMatrix",
	"divisor",
	"bias",
	"targetX",
	"targetY",
	"edgeMode",
	"preserveAlpha",
	"surfaceScale",
	"diffuseConstant",
	"specularConstant",
	"specularExponent",
	"kernelUnitLength",
	"azimuth",
	"elevation",
	"z",
	"pointsAtX",
	"pointsAtY",
	"pointsAtZ",
	"limitingConeAngle",
	"baseFrequency",
	"numOctaves",
	"seed",
	"stitchTiles",
	"role",
	"aria-label",
	"aria-labelledby",
	"aria-describedby",
	"aria-hidden",
]);

/** CSS functions a value may call; `url()` only as `url(#id)`. */
const FUNCTIONS = new Set([
	"url",
	"rgb",
	"rgba",
	"hsl",
	"hsla",
	"matrix",
	"translate",
	"scale",
	"rotate",
	"skewx",
	"skewy",
]);

const NAME = /^[A-Za-z_][\w.:-]*/;
const LOCAL_REF = /^#[A-Za-z_][\w.:-]*$/;
const RASTER_DATA = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/;

/** XML 1.0 `Char`: tab, LF, CR and the rest of Unicode minus C0, surrogates, U+FFFE/U+FFFF. */
function isXmlChar(code: number): boolean {
	return (
		code === 0x9 ||
		code === 0xa ||
		code === 0xd ||
		(code >= 0x20 && code <= 0xd7ff) ||
		(code >= 0xe000 && code <= 0xfffd) ||
		(code >= 0x10000 && code <= 0x10ffff)
	);
}

function checkCharacters(source: string): void {
	for (const ch of source) {
		const code = ch.codePointAt(0) ?? 0;
		if (!isXmlChar(code)) unsafe(`character U+${code.toString(16).toUpperCase()}`);
	}
}

const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** XML's exact forms, case-sensitive: `&#x` is lowercase, entity names too. */
const REFERENCE = /^&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/;

/** Resolves references in text or an attribute; any other `&` is unsafe. */
function decodeEntities(value: string): string {
	let out = "";
	let i = 0;
	for (;;) {
		const amp = value.indexOf("&", i);
		if (amp === -1) return out + value.slice(i);
		const match = REFERENCE.exec(value.slice(amp));
		if (!match) unsafe(`malformed or undeclared entity at "${value.slice(amp, amp + 12)}"`);
		const [reference, hex, decimal, name] = match;
		if (name !== undefined) out += value.slice(i, amp) + (PREDEFINED[name] ?? "");
		else {
			const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal);
			if (!isXmlChar(code)) unsafe(`character reference ${reference}`);
			out += value.slice(i, amp) + String.fromCodePoint(code);
		}
		i = amp + reference.length;
	}
}

/** The reason a presentation value is unsafe, or null: no CSS escapes, at-rules or comments, no function but colours, transforms and `url(#id)`. */
function valueProblem(value: string, where: string): string | null {
	if (/[\\@]|\/\*/.test(value)) return `escape, at-rule or comment in ${where}`;
	// an unclosed url( would swallow what follows; checked first, so url( targets cannot nest
	let depth = 0;
	for (const ch of value) {
		if (ch === "(") depth++;
		else if (ch === ")" && --depth < 0) break;
	}
	if (depth !== 0) return `unbalanced parentheses in ${where}`;
	// each function name sits between the previous "(" and this one: a linear scan, no regex
	let from = 0;
	for (let open = value.indexOf("("); open !== -1; open = value.indexOf("(", open + 1)) {
		let start = open;
		while (start > from && /\s/.test(value.charAt(start - 1))) start--;
		let name = start;
		while (name > from && /[A-Za-z-]/.test(value.charAt(name - 1))) name--;
		const fn = value.slice(name, start).toLowerCase();
		if (!FUNCTIONS.has(fn)) return `${fn || "a bare"}() in ${where}`;
		if (fn === "url") {
			const close = value.indexOf(")", open);
			const target = value
				.slice(open + 1, close)
				.trim()
				.replace(/^(["'])(.*)\1$/, "$2");
			if (!LOCAL_REF.test(target)) return `url() to something other than #id in ${where}`;
		}
		from = open + 1;
	}
	return null;
}

interface Tag {
	name: string;
	attributes: Map<string, string>;
	selfClosing: boolean;
	end: number;
}

/** Reads `<name attr="v" …>` from `start` (the `<`); throws on anything not well-formed. */
function readTag(source: string, start: number): Tag {
	const name = NAME.exec(source.slice(start + 1))?.[0];
	if (!name) unsafe("malformed tag");
	const attributes = new Map<string, string>();
	let i = start + 1 + name.length;
	for (;;) {
		while (i < source.length && /\s/.test(source.charAt(i))) i++;
		if (i >= source.length) unsafe("unterminated tag");
		if (source.startsWith("/>", i)) return { name, attributes, selfClosing: true, end: i + 2 };
		if (source.charAt(i) === ">") return { name, attributes, selfClosing: false, end: i + 1 };
		const attribute = NAME.exec(source.slice(i))?.[0];
		if (!attribute) unsafe("malformed attribute");
		i += attribute.length;
		while (/\s/.test(source.charAt(i))) i++;
		// XML: every attribute has a quoted value, and appears once
		if (source.charAt(i) !== "=") unsafe(`attribute ${attribute} without a value`);
		i++;
		while (/\s/.test(source.charAt(i))) i++;
		const quote = source.charAt(i);
		if (quote !== '"' && quote !== "'") unsafe(`unquoted attribute ${attribute}`);
		const close = source.indexOf(quote, i + 1);
		if (close === -1) unsafe("unterminated attribute");
		if (attributes.has(attribute)) unsafe(`duplicate attribute ${attribute}`);
		attributes.set(attribute, decodeEntities(source.slice(i + 1, close)));
		i = close + 1;
	}
}

type Namespaces = ReadonlyMap<string, string>;

function split(name: string): [string, string] {
	const colon = name.indexOf(":");
	return colon === -1 ? ["", name] : [name.slice(0, colon), name.slice(colon + 1)];
}

/** Collects problems; rejecting throws on the first, sanitizing records it and drops the thing. */
class Policy {
	readonly removed: string[] = [];
	private readonly sanitize: boolean;
	constructor(sanitize: boolean) {
		this.sanitize = sanitize;
	}
	/** true when the caller must drop the thing */
	drop(problem: string): boolean {
		if (!this.sanitize) unsafe(problem);
		this.removed.push(problem);
		return true;
	}
}

/** The tag's namespace declarations on top of its parent's; only SVG and XLink may be bound. */
function declare(tag: Tag, parent: Namespaces, policy: Policy): Namespaces {
	const scope = new Map(parent);
	for (const [name, value] of [...tag.attributes]) {
		if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
		if (value !== SVG_NS && value !== XLINK_NS) {
			policy.drop(`namespace ${value}`);
			tag.attributes.delete(name);
			// an unbound default namespace leaves its elements outside SVG, so they are dropped
			if (name === "xmlns") scope.set("", value);
			continue;
		}
		scope.set(name === "xmlns" ? "" : name.slice(6), value);
	}
	return scope;
}

function cleanStyle(value: string, where: string, policy: Policy): string {
	const kept: string[] = [];
	for (const declaration of value.split(";")) {
		if (!declaration.trim()) continue;
		const colon = declaration.indexOf(":");
		if (colon === -1) {
			policy.drop(`malformed style in ${where}`);
			continue;
		}
		const property = declaration.slice(0, colon).trim().toLowerCase();
		if (!STYLE_PROPERTIES.has(property)) {
			policy.drop(`style property ${property} in ${where}`);
			continue;
		}
		const problem = valueProblem(declaration.slice(colon + 1), where);
		if (problem) policy.drop(problem);
		else kept.push(declaration.trim());
	}
	return kept.join("; ");
}

/** Checks the element and its attributes; false when the element itself must be dropped. */
function checkTag(tag: Tag, scope: Namespaces, policy: Policy): boolean {
	const [prefix, element] = split(tag.name);
	if (scope.get(prefix) !== SVG_NS) return !policy.drop(`<${tag.name}> outside the SVG namespace`);
	if (!ELEMENTS.has(element)) return !policy.drop(`<${tag.name}> element`);
	for (const [name, value] of [...tag.attributes]) {
		if (name === "xmlns" || name.startsWith("xmlns:")) continue;
		const [attributePrefix, attribute] = split(name);
		const namespace = attributePrefix === "xml" ? XML_NS : scope.get(attributePrefix);
		const allowed =
			attributePrefix === ""
				? ATTRIBUTES.has(attribute)
				: (namespace === XLINK_NS && attribute === "href") ||
					(namespace === XML_NS && (attribute === "space" || attribute === "lang"));
		const where = `${name} on <${tag.name}>`;
		let problem: string | null = null;
		if (!allowed) problem = `${name} attribute on <${tag.name}>`;
		else if (attribute === "href") {
			const target = value.trim();
			const ok = element === "image" ? RASTER_DATA.test(target) : LOCAL_REF.test(target);
			if (!ok)
				problem = `${where}: ${element === "image" ? "not a PNG/JPEG/WebP data URL" : "not #id"}`;
		} else if (attribute === "style") {
			const clean = cleanStyle(value, where, policy);
			if (clean) tag.attributes.set(name, clean);
			else tag.attributes.delete(name);
		} else problem = valueProblem(value, where);
		if (problem && policy.drop(problem)) tag.attributes.delete(name);
	}
	if (element === "image" && ![...tag.attributes.keys()].some((name) => split(name)[1] === "href"))
		return !policy.drop("<image> without an embedded picture");
	return true;
}

const escapeAttribute = (value: string) =>
	value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/"/g, "&quot;")
		.replace(/\t/g, "&#x9;")
		.replace(/\n/g, "&#xA;")
		.replace(/\r/g, "&#xD;");

function serialize(tag: Tag): string {
	const attributes = [...tag.attributes]
		.map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`)
		.join("");
	return `<${tag.name}${attributes}${tag.selfClosing ? "/>" : ">"}`;
}

/** A length in user units (unitless or px), or null for %, em and friends. */
function length(value: string | undefined): number | null {
	const match = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*(?:px)?\s*$/i.exec(value ?? "");
	return match ? Number(match[1]) : null;
}

function svgSize(root: Tag): { width?: number; height?: number } {
	const width = length(root.attributes.get("width"));
	const height = length(root.attributes.get("height"));
	if (width && height) return { width: Math.ceil(width), height: Math.ceil(height) };
	const box = (root.attributes.get("viewBox") ?? "")
		.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (box.length === 4 && box.every(Number.isFinite)) {
		const [, , w = 0, h = 0] = box;
		if (w > 0 && h > 0) return { width: Math.ceil(w), height: Math.ceil(h) };
	}
	return {};
}

const DECLARATION =
	/^\s+version\s*=\s*(["'])1\.\d+\1(?:\s+encoding\s*=\s*(["'])([A-Za-z][\w.-]*)\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\4)?\s*$/;

/** The bytes were scanned as UTF-8, so the declaration may name no other encoding. */
function checkDeclaration(content: string): void {
	// a real declaration is short; the cap keeps the regex below linear in practice
	const match = content.length <= 256 ? DECLARATION.exec(content) : null;
	if (!match) unsafe("malformed XML declaration");
	const encoding = match[3];
	if (encoding !== undefined && encoding.toLowerCase() !== "utf-8") unsafe(`encoding ${encoding}`);
}

/**
 * Walks the document as XML (comments, processing instructions, tags and text) with a stack of
 * open elements and their namespaces. Anything malformed is rejected even when sanitizing, since
 * a browser's parser might read it differently from this one.
 */
function walk(source: string, policy: Policy): { svg: string; root: Tag } {
	const stack: { name: string; scope: Namespaces; dropped: boolean }[] = [];
	let root: Tag | null = null;
	let closed = false;
	let out = "";
	let i = 0;
	while (i < source.length) {
		const lt = source.indexOf("<", i);
		const chunk = source.slice(i, lt === -1 ? source.length : lt);
		if (chunk.trim() && (!root || closed)) unsafe("text outside the root element");
		decodeEntities(chunk);
		const dropping = stack.at(-1)?.dropped ?? false;
		if (!dropping) out += chunk;
		if (lt === -1) break;
		if (source.startsWith("<!--", lt)) {
			const end = source.indexOf("-->", lt + 4);
			if (end === -1) unsafe("unterminated comment");
			// XML forbids these; HTML parsers end the comment early on them
			const body = source.slice(lt + 4, end);
			if (/^-?>/.test(body) || body.includes("--") || body.endsWith("-"))
				unsafe("malformed comment");
			i = end + 3;
		} else if (source.startsWith("<!", lt)) {
			unsafe("DOCTYPE, entity declaration or CDATA");
		} else if (source.startsWith("<?", lt)) {
			const end = source.indexOf("?>", lt + 2);
			if (end === -1) unsafe("unterminated processing instruction");
			const target = NAME.exec(source.slice(lt + 2))?.[0] ?? "";
			// only the XML declaration, at the very start (the decoder has dropped any BOM)
			if (target !== "xml" || lt !== 0) unsafe(`<?${target}?>`);
			checkDeclaration(source.slice(lt + 5, end));
			out += source.slice(lt, end + 2);
			i = end + 2;
		} else if (source.startsWith("</", lt)) {
			const match = /^<\/([A-Za-z_][\w.:-]*)\s*>/.exec(source.slice(lt));
			const open = stack.pop();
			if (!match || !open || open.name !== match[1]) unsafe("mismatched closing tag");
			if (!open.dropped) out += `</${open.name}>`;
			if (stack.length === 0) closed = true;
			i = lt + match[0].length;
		} else {
			const tag = readTag(source, lt);
			if (!root) {
				// the type check: only an <svg> root is an SVG at all
				if (split(tag.name)[1] !== "svg") unsupported();
				root = tag;
			} else if (closed) unsafe("a second root element");
			const parent = stack.at(-1);
			const scope = declare(tag, parent?.scope ?? new Map(), policy);
			// inside a dropped element nothing is kept, so nothing more needs checking
			const dropped = parent?.dropped || !checkTag(tag, scope, policy);
			if (tag === root && dropped) unsafe("the root element");
			if (!dropped) out += serialize(tag);
			if (!tag.selfClosing) stack.push({ name: tag.name, scope, dropped });
			else if (tag === root) closed = true;
			i = tag.end;
		}
	}
	if (!root) return unsupported();
	if (!closed || stack.length > 0) unsafe("unclosed elements");
	return { svg: out, root };
}

/** How far into a document `rootElement` looks for the root; prologs are short. */
const MAX_PROLOG = 1024 * 1024;

/**
 * The first element's local name after the prolog (whitespace, `<?…?>`, comments, a DOCTYPE),
 * which decides whether the text is an SVG at all. A linear scan: no regex can backtrack here.
 */
function rootElement(source: string): string | null {
	const text = source.length > MAX_PROLOG ? source.slice(0, MAX_PROLOG) : source;
	let i = 0;
	for (;;) {
		while (i < text.length && /\s/.test(text.charAt(i))) i++;
		if (text.charAt(i) !== "<") return null;
		if (text.startsWith("<?", i)) {
			const end = text.indexOf("?>", i + 2);
			if (end === -1) return null;
			i = end + 2;
		} else if (text.startsWith("<!--", i)) {
			const end = text.indexOf("-->", i + 4);
			if (end === -1) return null;
			i = end + 3;
		} else if (text.slice(i, i + 9).toUpperCase() === "<!DOCTYPE") {
			// an internal subset runs to "]", then the declaration ends at ">"
			const close = text.indexOf(">", i);
			const subset = text.indexOf("[", i);
			if (subset !== -1 && (close === -1 || subset < close)) {
				const end = text.indexOf("]", subset);
				if (end === -1) return null;
				i = text.indexOf(">", end);
			} else i = close;
			if (i === -1) return null;
			i++;
		} else {
			const name = NAME.exec(text.slice(i + 1, i + 257))?.[0];
			return name ? split(name)[1] : null;
		}
	}
}

const UTF16_32_BOMS = [
	[0xfe, 0xff],
	[0xff, 0xfe],
	[0x00, 0x00, 0xfe, 0xff],
];

/**
 * True when the bytes (leniently decoded) have an `<svg>` root: meant as an SVG, safe or not.
 * Give it the whole document: a long prolog can push the root past any prefix.
 */
export function looksLikeSvg(bytes: Uint8Array): boolean {
	return rootElement(new TextDecoder("utf-8").decode(bytes)) === "svg";
}

/**
 * Checks an SVG upload: UTF-8 only (a UTF-8 BOM is dropped), strict XML, no DOCTYPE or entities,
 * and only static drawing: no script, foreignObject, links, animation, style sheets, event
 * handlers, external references or `javascript:`/`data:` URLs (raster `data:` images excepted).
 * Serve the result as `image/svg+xml; charset=utf-8`, so browsers decode it as it was checked.
 */
export function validateSvg(
	input: Uint8Array | string,
	{ sanitize = false }: SvgOptions = {},
): SvgResult {
	try {
		let source: string;
		if (typeof input === "string") source = input.replace(/^\uFEFF/, "");
		else {
			if (UTF16_32_BOMS.some((bom) => bom.every((byte, i) => input[i] === byte)))
				unsafe("UTF-16 or UTF-32 byte-order mark");
			if (rootElement(new TextDecoder("utf-8").decode(input)) !== "svg") unsupported();
			try {
				source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(input);
			} catch {
				unsafe("not valid UTF-8");
			}
		}
		checkCharacters(source);
		const policy = new Policy(sanitize);
		const { svg, root } = walk(source, policy);
		return { ok: true, svg, ...svgSize(root), removed: policy.removed };
	} catch (error) {
		if (error instanceof SvgRejected) return { ok: false, code: error.code, reason: error.message };
		throw error;
	}
}
