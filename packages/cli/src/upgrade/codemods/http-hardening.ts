import type { Codemod } from "../codemods.ts";

/** Files this release adds; written when the app has none at that path (and the app's features render it). */
const ADDED = ["src/core/http/redact.ts", "src/core/http/idempotency.ts"];

const HTTP = "src/apps/http.ts";
const RATE_LIMIT = "src/core/http/rate-limit.ts";

/** Generated files that change; regenerated only when the app never changed them. */
const CHANGED: Record<string, string> = {
	[HTTP]:
		"createApp takes `trustProxy: { trustedHops: env.TRUSTED_PROXY_HOPS, trustedHeader: env.TRUSTED_PROXY_HEADER }` and `redactPath` (from #core/http/redact), then `app.use(requireOriginSecret({ secret: env.ORIGIN_SECRET }))`; better-auth gets `clientIp(c)`",
	[RATE_LIMIT]: "the default key is `clientIp(c)` (it follows createApp's trustProxy)",
	"src/apps/instrument.ts": "startTelemetry takes `redactPath` from #core/http/redact",
	"src/core/config/env.ts":
		"add TRUSTED_PROXY_HEADER and ORIGIN_SECRET (both optional) as a new app has them",
	".env.example": "add TRUSTED_PROXY_HEADER and ORIGIN_SECRET",
};

/** better-auth tables that gain unique constraints. */
const AUTH_SCHEMAS = [
	"src/modules/users/db/auth.schema.ts",
	"src/modules/users/db/organization.schema.ts",
	"prisma/models/auth.prisma",
	"prisma/models/organization.prisma",
];

const DEDUPE = [
	"before migrating, remove duplicates the old schema allowed, e.g. on Postgres:",
	"    DELETE FROM members m USING members d WHERE m.organization_id = d.organization_id AND m.user_id = d.user_id AND m.created_at > d.created_at;",
	"    DELETE FROM accounts a USING accounts d WHERE a.provider_id = d.provider_id AND a.account_id = d.account_id AND a.created_at > d.created_at;",
	"  (on MySQL the same with `DELETE m FROM members m JOIN members d ON …`)",
].join("\n");

/**
 * Trusted proxies and origin secret, secret path redaction, Idempotency-Key, and unique
 * (providerId, accountId) / (organizationId, userId) on better-auth's accounts and members.
 */
export const httpHardening: Codemod = {
	version: "0.25.0",
	id: "http-hardening",
	description:
		"Trusted proxy header and origin secret, secret path redaction, idempotency keys, unique auth accounts and members",
	async run(ctx) {
		const manual: string[] = [];
		for (const path of ADDED) {
			const next = await ctx.renderCurrent(path);
			if (next === undefined) continue;
			const text = await ctx.read(path).catch(() => undefined);
			if (text === undefined) await ctx.write(path, next);
		}
		// CHANGED lists http.ts first: rate-limit.ts's clientIp(c) is only right once http.ts sets trustProxy
		let trustsProxies = false;
		for (const [path, what] of Object.entries(CHANGED)) {
			const text = await ctx.read(path).catch(() => undefined);
			const current = await ctx.renderCurrent(path);
			if (path === HTTP) trustsProxies = text === undefined || text === current;
			if (text === undefined || text === current) continue;
			if (path === RATE_LIMIT && !trustsProxies) {
				manual.push(
					`${RATE_LIMIT} was kept because ${HTTP} doesn't pass trustProxy to createApp yet: add trustProxy there first, then key rate limits on clientIp(c); until then they keep their own trustedHops`,
				);
				continue;
			}
			if (await ctx.baseline.isUnchanged(path, text)) {
				await ctx.regenerate(path);
				if (path === HTTP) trustsProxies = true;
			} else {
				if (path === HTTP) trustsProxies = text.includes("trustProxy");
				manual.push(`${path} is customised and was kept: ${what}`);
			}
		}
		let schemas = false;
		for (const path of AUTH_SCHEMAS) {
			const text = await ctx.read(path).catch(() => undefined);
			const next = await ctx.renderCurrent(path);
			if (text === undefined || next === undefined || text === next) continue;
			if (await ctx.baseline.isUnchanged(path, text)) {
				await ctx.regenerate(path);
				schemas = true;
			} else
				manual.push(
					`${path} is customised and was kept: add a unique index on accounts (providerId, accountId) and members (organizationId, userId), as a new app has`,
				);
		}
		if (schemas || manual.some((m) => m.includes("unique index")))
			manual.push(
				"concurrent first sign-ins could create duplicate accounts or memberships; generate the migration with `tatara db generate --name auth-unique`",
				DEDUPE,
			);
		if (manual.length > 0)
			ctx.report.notes.push(
				`HTTP hardening, by hand:\n${manual.map((m) => `  - ${m}`).join("\n")}`,
			);
	},
};
