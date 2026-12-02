import { createHash, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { ForbiddenError } from "./errors.ts";

export interface OriginSecretOptions {
	/**
	 * The value the app's edge (a Cloudflare transform rule, a load balancer) adds to every request it
	 * forwards; several while rotating. Unset or empty: the middleware does nothing (local, tests).
	 */
	secret: string | readonly (string | undefined)[] | undefined;
	/** default "x-origin-secret" */
	header?: string;
	/** paths the platform calls from inside, without the secret; default `/health` and `/ready` */
	skipPaths?: readonly string[];
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Whether `given` equals one of `secrets`, in time that does not depend on how much of it matched. */
export function matchesSecret(secrets: readonly string[], given: string | undefined): boolean {
	if (!given) return false;
	const candidate = digest(given);
	let match = false;
	// every secret is compared, so timing doesn't tell which one (or whether an early one) matched
	for (const secret of secrets) match = timingSafeEqual(digest(secret), candidate) || match;
	return match;
}

/**
 * 403 for requests without the edge's secret header, i.e. ones that went around the proxy. Behind
 * it, a header the proxy sets (cf-connecting-ip) can be trusted for the client address.
 */
export function requireOriginSecret(options: OriginSecretOptions): MiddlewareHandler {
	const secrets = (
		typeof options.secret === "string" ? [options.secret] : (options.secret ?? [])
	).filter((s): s is string => typeof s === "string" && s.length > 0);
	const header = options.header ?? "x-origin-secret";
	const skip = new Set(options.skipPaths ?? ["/health", "/ready"]);
	return async (c: Context, next) => {
		if (
			secrets.length === 0 ||
			skip.has(c.req.path) ||
			matchesSecret(secrets, c.req.header(header))
		)
			return next();
		throw new ForbiddenError();
	};
}
