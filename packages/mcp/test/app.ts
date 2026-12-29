/** A small app with accounts, two companies and the connector, for this package's tests. */
import type { Server } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { serve } from "@hono/node-server";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
	Client,
	type OAuthClientProvider,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { createAuthInstance, currentPrincipal, requireAuth } from "@tatara/auth";
import { handleErrors } from "@tatara/http";
import { memoryAdapter } from "better-auth/adapters/memory";
import { admin, bearer, organization } from "better-auth/plugins";
import type { Hono } from "hono";
import { pino } from "pino";
import { z } from "zod";
import {
	createMcp,
	createToolRunner,
	defineMcpTool,
	type McpAuthOptions,
	type McpWrite,
	mcpAuth,
} from "../src/index.ts";

type Row = Record<string, unknown>;
export type Mode = McpAuthOptions["orgs"];

const CALLBACK = "http://localhost:4999/cb";
const freePort = () =>
	new Promise<number>((ok) => {
		const probe = createServer().listen(0, () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => ok(port));
		});
	});

const grants: Record<string, string[]> = {
	owner: ["note:read", "note:create"],
	viewer: ["note:read"],
};
export const notes = (seen: { orgId: string | null }[] = []) => [
	defineMcpTool({
		name: "list_notes",
		title: "List notes",
		description: "Lists the notes",
		input: z.object({}),
		output: z.array(z.string()),
		permission: "note:read",
		effect: "read",
		execute: ({ principal }) => {
			seen.push({ orgId: principal.orgId });
			return [];
		},
	}),
	defineMcpTool({
		name: "create_note",
		title: "Create a note",
		description: "Creates a note",
		input: z.object({ text: z.string() }),
		output: z.object({ id: z.string() }),
		permission: "note:create",
		effect: "write",
		execute: ({ progress }) => {
			progress("Saving");
			return { id: "n1" };
		},
	}),
	defineMcpTool({
		name: "delete_note",
		title: "Delete a note",
		description: "Deletes a note",
		input: z.object({ id: z.string() }),
		output: z.object({}),
		permission: "note:create",
		effect: "destructive",
		execute: () => ({}),
	}),
];

export interface Connection {
	client: Client;
	token: string;
	refresh: string;
	clientId: string;
}
interface SignInOptions {
	as?: string;
	/** The company chosen on the pick page */
	choose?: string;
	scope?: string;
	clientId?: string;
	/** Runs on the permission page, before "Allow" */
	atConsent?: (query: string) => Promise<void>;
	/** Stops with the sign-in code unused */
	keepCode?: boolean;
	/** What the permission page sends besides the answer */
	consentBody?: Row;
}

export async function startApp(
	orgs: Mode,
	extend?: (
		app: Hono,
		auth: ReturnType<typeof createAuthInstance>,
		authOptions: McpAuthOptions,
	) => void,
	allowDynamicRegistration = true,
	scopes = ["note:read", "note:create"],
) {
	const port = await freePort();
	const url = `http://localhost:${port}`;
	const db: Record<string, Row[]> = Object.fromEntries(
		[
			"user session account verification organization member invitation jwks oauthClient",
			"oauthResource oauthClientResource oauthRefreshToken oauthAccessToken oauthConsent",
			"oauthClientAssertion rateLimit",
		]
			.join(" ")
			.split(" ")
			.map((model) => [model, []]),
	);
	const authOptions: McpAuthOptions = {
		appUrl: url,
		pages: { signIn: "/login", consent: "/consent", pickOrg: "/pick" },
		scopes,
		orgs,
		allowDynamicRegistration,
	};
	const connector = mcpAuth(authOptions);
	const instance = createAuthInstance({
		baseURL: url,
		secret: "a-test-secret-that-is-long-enough-for-better-auth",
		database: memoryAdapter(db),
		emailAndPassword: { enabled: true },
		rateLimit: { enabled: false },
		telemetry: { enabled: false },
		disabledPaths: connector.disabledPaths,
		plugins: [organization(), admin(), bearer(), ...connector.plugins],
	});
	const logger = pino({ level: "silent" });
	const writes: McpWrite[] = [];
	const calls: { orgId: string | null }[] = [];
	const runner = createToolRunner({
		tools: notes(calls),
		can: async (p, key) =>
			(!p.limit || p.limit.includes(key)) &&
			(orgs.mode === "none" || (grants[p.orgRole ?? ""] ?? []).includes(key)),
		onWrite: async (w) => {
			writes.push(w);
		},
		logger,
	});
	const app = new OpenAPIHono();
	handleErrors(app as never);
	createMcp({
		auth: instance.auth,
		authOptions,
		runner,
		name: "notes",
		version: "1.0.0",
		logger,
	}).mount(app);
	app.all("/api/auth/*", (c) => instance.handleRequest(c));
	app.get("/api/me", instance.attachPrincipal, requireAuth(), (c) =>
		c.json({ id: currentPrincipal(c as never).userId }),
	);
	extend?.(app as never, instance as never, authOptions);
	const server = await new Promise<Server>((ok) => {
		const s = serve({ fetch: app.fetch, port, hostname: "localhost" }, () => ok(s as Server));
	});

	const cookies: Record<string, string> = {};
	const users: Record<string, string> = {};
	const post = (path: string, body: Row, who?: string) =>
		fetch(`${url}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: url,
				...(who ? { cookie: cookies[who] ?? "" } : {}),
			},
			body: JSON.stringify(body),
		});
	async function addPerson(name: string) {
		const r = await post("/api/auth/sign-up/email", {
			name,
			email: `${name}@example.test`,
			password: "password1234",
		});
		cookies[name] = r.headers
			.getSetCookie()
			.map((c) => c.split(";")[0])
			.join("; ");
		users[name] = ((await r.json()) as { user: { id: string } }).user.id;
	}
	const orgIds: Record<string, string> = {};
	function addOrg(slug: string) {
		orgIds[slug] = `org-${slug}`;
		db.organization?.push({ id: orgIds[slug], slug, name: slug, createdAt: new Date() });
	}
	function addMember(name: string, slug: string, role = "owner") {
		db.member?.push({
			id: `${name}-${slug}`,
			organizationId: orgIds[slug],
			userId: users[name],
			role,
			createdAt: new Date(),
		});
	}
	await addPerson("sara");
	await addPerson("omar");
	for (const slug of ["acme", "beta"]) {
		addOrg(slug);
		addMember("sara", slug);
	}

	const address = (slug?: string) => (slug ? `${url}/c/${slug}/mcp` : `${url}/mcp`);

	/** Clicks through the pages as a browser would. Better Auth answers `fetch` with the next address. */
	async function approve(start: URL, o: SignInOptions): Promise<URL> {
		const who = o.as ?? "sara";
		const nextOf = async (r: Response) => {
			const to = r.headers.get("location");
			const body = to ? null : ((await r.clone().json()) as { url?: string });
			if (!to && !body?.url) throw new Error(`stuck: ${r.status} ${await r.text()}`);
			return new URL(to ?? body?.url ?? "", url);
		};
		let next = await nextOf(
			await fetch(start, { headers: { cookie: cookies[who] ?? "" }, redirect: "manual" }),
		);
		for (let i = 0; i < 5; i++) {
			const oauth_query = next.search.slice(1);
			if (next.pathname === "/pick") {
				await post(
					"/api/auth/organization/set-active",
					{ organizationId: orgIds[o.choose ?? "acme"] },
					who,
				);
				next = await nextOf(
					await post("/api/auth/oauth2/continue", { postLogin: true, oauth_query }, who),
				);
			} else if (next.pathname === "/consent") {
				await o.atConsent?.(oauth_query);
				const picked = orgs.mode === "pick" ? { organizationId: orgIds[o.choose ?? "acme"] } : {};
				next = await nextOf(
					await post(
						"/api/auth/oauth2/consent",
						{ accept: true, oauth_query, ...picked, ...o.consentBody },
						who,
					),
				);
			} else return next;
		}
		throw new Error(`stuck at ${next}`);
	}

	/** Connects as Claude does, with the official client. */
	async function connect(slug?: string, o: SignInOptions = {}): Promise<Connection> {
		// biome-ignore lint/suspicious/noExplicitAny: the client's own shapes, kept as they come
		const kept: any = o.clientId ? { info: { client_id: o.clientId } } : {};
		let to: URL | undefined;
		const authProvider: OAuthClientProvider = {
			redirectUrl: CALLBACK,
			clientMetadata: {
				client_name: "Test AI",
				redirect_uris: [CALLBACK],
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
			},
			clientInformation: () => kept.info,
			saveClientInformation: (info) => {
				kept.info = info;
			},
			tokens: () => kept.tokens,
			saveTokens: (tokens) => {
				kept.tokens = tokens;
			},
			redirectToAuthorization: (u) => {
				to = u;
			},
			saveCodeVerifier: (v) => {
				kept.verifier = v;
			},
			codeVerifier: () => kept.verifier,
		};
		const transport = () =>
			new StreamableHTTPClientTransport(new URL(address(slug)), { authProvider });
		const first = transport();
		await new Client({ name: "test", version: "1" }).connect(first).catch((err) => {
			if (!to) throw err;
		});
		if (!to) throw new Error("the server asked for no sign-in");
		if (o.scope) to.searchParams.set("scope", o.scope);
		const back = await approve(to, o);
		if (o.keepCode) throw new Error("code kept");
		await first.finishAuth(back.searchParams);
		const client = new Client({ name: "test", version: "1" });
		await client.connect(transport());
		return {
			client,
			token: kept.tokens.access_token,
			refresh: kept.tokens.refresh_token,
			clientId: kept.info.client_id,
		};
	}

	const send = (
		path: string,
		token?: string,
		headers: Record<string, string> = {},
		body: Row = {},
	) =>
		fetch(`${url}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...(token ? { authorization: `Bearer ${token}` } : {}),
				...headers,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", ...body }),
		});
	return {
		url,
		db,
		authOptions,
		auth: instance.auth,
		writes,
		calls,
		users,
		orgIds,
		cookies,
		post,
		send,
		connect,
		addPerson,
		addOrg,
		addMember,
		refresh: (c: Connection) =>
			fetch(`${url}/api/auth/oauth2/token`, {
				method: "POST",
				body: new URLSearchParams({
					grant_type: "refresh_token",
					refresh_token: c.refresh,
					client_id: c.clientId,
				}),
			}),
		close: () => {
			(server as Server & { closeAllConnections(): void }).closeAllConnections();
			return new Promise((ok) => server.close(ok));
		},
	};
}
export type TestApp = Awaited<ReturnType<typeof startApp>>;
