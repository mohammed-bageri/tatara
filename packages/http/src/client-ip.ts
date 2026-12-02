import { isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";

/** Which proxies the app believes about the caller's address. */
export interface ClientIpOptions {
	/** proxies in front that append to X-Forwarded-For (a load balancer, Cloud Run: 1) */
	trustedHops?: number;
	/**
	 * A header the app's own proxy sets to the client address (cf-connecting-ip, x-real-ip).
	 * Only safe when nothing reaches the app around that proxy, e.g. behind `requireOriginSecret`.
	 */
	trustedHeader?: string;
}

const CONFIG = "tatara.clientIp";

/**
 * The client address from X-Forwarded-For, counting `trustedHops` proxies from the right.
 * Entries to the left of those were sent by the client and can be forged.
 */
export function trustedClientIp(
	forwardedFor: string | null | undefined,
	trustedHops: number,
): string | undefined {
	if (!forwardedFor || trustedHops <= 0) return undefined;
	// an empty entry still counts as a hop, so it can't shift trust onto a client-sent one
	const hops = forwardedFor.split(",").map((entry) => entry.trim());
	const entry = hops[Math.max(0, hops.length - trustedHops)];
	return entry && isIP(entry) !== 0 ? entry : undefined;
}

/** Makes `clientIp(c)` without options use these for the rest of the request; `createApp({ trustProxy })` adds it. */
export function trustProxy(options: ClientIpOptions): MiddlewareHandler {
	return createMiddleware(async (c, next) => {
		(c.set as (key: string, value: unknown) => void)(CONFIG, options);
		await next();
	});
}

/** What `trustProxy` configured for this request, if anything. */
export function trustedProxyOptions(c: Context): ClientIpOptions | undefined {
	return (c.get as (key: string) => unknown)(CONFIG) as ClientIpOptions | undefined;
}

/**
 * The caller's address: from `trustedHeader` when the app's own proxy sets the client address in
 * one (x-real-ip, cf-connecting-ip), else from X-Forwarded-For when `trustedHops` proxies sit in
 * front (Cloud Run, a load balancer: 1), else the socket's peer. Undefined when none is known.
 * Without `options`, what `trustProxy` (`createApp({ trustProxy })`) configured applies.
 */
export function clientIp(c: Context, options?: ClientIpOptions): string | undefined {
	const config = options ?? trustedProxyOptions(c) ?? {};
	if (config.trustedHeader) {
		const value = c.req.header(config.trustedHeader)?.trim();
		if (value && isIP(value) !== 0) return value;
	}
	const forwarded = trustedClientIp(c.req.header("x-forwarded-for"), config.trustedHops ?? 0);
	if (forwarded) return forwarded;
	try {
		return getConnInfo(c).remote.address;
	} catch {
		return undefined;
	}
}

/**
 * A copy of `request` whose X-Forwarded-For is only `ip`, for handlers like better-auth that key
 * rate limits on that header and would otherwise trust whatever the client sent.
 */
export function withClientIp(request: Request, ip: string | undefined): Request {
	const headers = new Headers(request.headers);
	if (ip) headers.set("x-forwarded-for", ip);
	else headers.delete("x-forwarded-for");
	return new Request(request, { headers });
}
