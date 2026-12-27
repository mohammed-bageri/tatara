/** The addresses AI products use: sign-in information and the MCP server itself. */
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { isBannedNow, type Principal, type SessionAuth, userPrincipal } from "@tatara/auth";
import type { CoreLogger } from "@tatara/core";
import { parseUserOutput } from "better-auth/db";
import type { Context, Env, Hono } from "hono";
import { type McpAuthOptions, ORG_CLAIM } from "./auth.ts";
import { type Adapter, addresses, findOrg, type McpAuthInstance } from "./orgs.ts";
import { type McpServerOptions, serverFactory } from "./server.ts";

export interface CreateMcpOptions extends McpServerOptions {
	auth: McpAuthInstance;
	/** The same as given to `mcpAuth` */
	authOptions: McpAuthOptions;
	logger: CoreLogger;
}

const PROTECTED = "/.well-known/oauth-protected-resource";

export function createMcp(options: CreateMcpOptions): {
	/** Adds the MCP address and the sign-in information at the root of the app's web address */
	mount<E extends Env>(app: Hono<E>): void;
} {
	const { auth, authOptions, logger } = options;
	const { mode } = authOptions.orgs;
	const address = addresses(authOptions.appUrl);
	const origin = authOptions.appUrl.replace(/\/+$/, "");
	const issuer = `${origin}${authOptions.authPath ?? "/api/auth"}`;
	for (const { name, permission } of options.runner.tools) {
		if (permission !== null && !authOptions.scopes.includes(permission)) {
			throw new Error(
				`@tatara/mcp: "${name}" needs "${permission}", which is not in the scopes given to mcpAuth`,
			);
		}
	}
	const makeServer = serverFactory(options);
	const adapterOf = async () => ((await auth.$context) as { adapter: Adapter }).adapter;

	const handler = createMcpHandler(
		({ authInfo }) =>
			makeServer(authInfo?.extra?.principal as Principal, authInfo?.clientId as string),
		{ legacy: "stateless", onerror: (err) => logger.warn({ err }, "mcp request failed") },
	);

	/** The person behind a verified token, as they are now; null when any part of it has ended. */
	async function principalOf(
		claims: Record<string, unknown>,
		orgId: string | null,
	): Promise<Principal | null> {
		const adapter = await adapterOf();
		const { sub, azp: clientId, iat } = claims;
		if (typeof sub !== "string" || typeof clientId !== "string") return null;
		const consent = await adapter.findOne<{ scopes: string[]; createdAt: Date | string }>({
			model: "oauthConsent",
			where: [
				{ field: "clientId", value: clientId },
				{ field: "userId", value: sub },
				{ field: "referenceId", value: orgId },
			],
		});
		// a token from before a disconnect must not work again once the person reconnects
		if (!consent || Number(iat) * 1000 < new Date(consent.createdAt).getTime()) return null;
		const user = await adapter.findOne<{ id: string }>({
			model: "user",
			where: [{ field: "id", value: sub }],
		});
		if (!user || isBannedNow(user)) return null;
		const visible = parseUserOutput(auth.options as never, user as never) as { id: string };
		const connection = { connection: { clientId } };
		const principal = await userPrincipal(
			auth as unknown as SessionAuth,
			visible,
			orgId,
			connection,
		);
		if (principal.orgId !== orgId) return null;
		const given = String(claims.scope ?? "").split(" ");
		const limit = authOptions.scopes.filter((s) => given.includes(s) && consent.scopes.includes(s));
		return { ...principal, limit };
	}

	/** Answers at one address, for one organisation. */
	function serve(c: Context, resource: string, orgId: string | null): Promise<Response> {
		const check = requireMcpAuth(
			auth as never,
			async (request, claims) => {
				const principal =
					mode === "pick"
						? await principalOf(claims, (claims[ORG_CLAIM] as string | null) ?? "")
						: (claims[ORG_CLAIM] ?? null) === orgId
							? await principalOf(claims, orgId)
							: null;
				if (!principal) {
					const metadata = `${origin}${PROTECTED}${resource.slice(origin.length)}`;
					return Response.json(
						{ error: "invalid_token", error_description: "Connect this app again." },
						{
							status: 401,
							headers: {
								"www-authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"`,
							},
						},
					);
				}
				return handler.fetch(request, {
					authInfo: {
						token: "",
						clientId: String(claims.azp),
						scopes: principal.limit ?? [],
						extra: { principal },
					},
				});
			},
			{ resource, issuer, challengeScopes: authOptions.scopes },
		);
		return check(c.req.raw);
	}

	const allowedScopes = ["offline_access", ...authOptions.scopes];
	/** Better Auth only gives tokens for the addresses and permissions it has stored. */
	async function remember(resource: string) {
		const adapter = await adapterOf();
		const known = () =>
			adapter.findOne<{ allowedScopes?: string[] | null }>({
				model: "oauthResource",
				where: [{ field: "identifier", value: resource }],
			});
		const now = new Date();
		const row = await known();
		if (row) {
			// a release changed the permissions
			if (String(row.allowedScopes) !== String(allowedScopes)) {
				await adapter.update({
					model: "oauthResource",
					where: [{ field: "identifier", value: resource }],
					update: { allowedScopes, updatedAt: now },
				});
			}
			return;
		}
		try {
			await adapter.create({
				model: "oauthResource",
				data: {
					identifier: resource,
					name: resource,
					// always set: Prisma on Postgres refuses to leave a list out
					allowedScopes,
					disabled: false,
					createdAt: now,
					updatedAt: now,
				},
			});
		} catch (err) {
			// another request added it first
			if (!(await known())) throw err;
		}
	}

	return {
		mount(app) {
			if (mode === "address") {
				app.get(`${PROTECTED}/c/:slug/mcp`, async (c) => {
					const org = await findOrg(await adapterOf(), c.req.param("slug") ?? "");
					if (!org) return c.notFound();
					await remember(address.of(org.slug));
					return c.json({
						resource: address.of(org.slug),
						resource_name: options.name,
						authorization_servers: [issuer],
						scopes_supported: authOptions.scopes,
						bearer_methods_supported: ["header"],
					});
				});
				app.all("/c/:slug/mcp", async (c) => {
					const org = await findOrg(await adapterOf(), c.req.param("slug") ?? "");
					return org ? serve(c, address.of(org.slug), org.id) : c.notFound();
				});
			} else {
				app.get(`${PROTECTED}/mcp`, async (c) => {
					await remember(address.one);
					return auth.handler(c.req.raw);
				});
				app.all("/mcp", (c) => serve(c, address.one, null));
			}
			app.get("/.well-known/oauth-authorization-server/*", (c) => auth.handler(c.req.raw));
		},
	};
}
