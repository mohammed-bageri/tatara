import { createHash } from "node:crypto";
import type { Context } from "hono";

/** A weak ETag (`W/"…"`) from a resource version (`updatedAt`, a counter) or a hash of the body. */
export function weakEtag(input: string | number | Date | Uint8Array): string {
	const value =
		input instanceof Date
			? String(input.getTime())
			: input instanceof Uint8Array
				? input
				: String(input);
	return `W/"${createHash("sha256").update(value).digest("base64url").slice(0, 27)}"`;
}

const opaque = (tag: string) => tag.trim().replace(/^W\//, "");

/** Whether If-None-Match names `etag`, compared weakly as RFC 9110 has it for GET and HEAD. */
export function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
	if (!ifNoneMatch) return false;
	if (ifNoneMatch.trim() === "*") return true;
	const wanted = opaque(etag);
	return ifNoneMatch.split(",").some((tag) => opaque(tag) === wanted);
}

export interface ConditionalOptions {
	/** the resource's version; without it the ETag is a hash of the JSON body */
	version?: string | number | Date;
	/** default 200 */
	status?: 200 | 201;
	/** e.g. "private, no-cache": cached, but asked about every time */
	cacheControl?: string;
}

/**
 * `c.json(data)` with a weak ETag, or 304 Not Modified (no body) when the request's If-None-Match
 * already names it. Use in GET handlers; a version spares hashing the body.
 */
export function jsonWithEtag(
	c: Context,
	data: unknown,
	options: ConditionalOptions = {},
): Response {
	const body = JSON.stringify(data);
	const etag = weakEtag(options.version ?? new TextEncoder().encode(body));
	c.header("ETag", etag);
	if (options.cacheControl) c.header("Cache-Control", options.cacheControl);
	if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304);
	return c.body(body, options.status ?? 200, { "Content-Type": "application/json" });
}
