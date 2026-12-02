import { clientIp, type IdempotencyOptions, idempotency } from "@tatara/http";
import { cache } from "#core/cache/index";

/**
 * `middleware: [idempotent()]` on a POST/PUT/PATCH/DELETE route: a retry with the same
 * Idempotency-Key gets the first response again; per caller (principal, else IP).
 */
export function idempotent(options: Partial<Omit<IdempotencyOptions, "store">> = {}) {
	return idempotency({
		store: cache,
		scope: (c) => {
			const principal = c.get("principal") as {
				kind: string;
				userId: string;
				orgId: string | null;
			} | null;
			return principal
				? `${principal.kind}:${principal.userId}:${principal.orgId ?? ""}`
				: `ip:${clientIp(c) ?? "unknown"}`;
		},
		...options,
	});
}
