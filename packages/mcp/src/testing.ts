/** Test helpers: the official client, connected to the app's tools without a network or sign-in. */
import {
	Client,
	InMemoryTransport,
	type OAuthClientProvider,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { Principal } from "@tatara/auth";
import type { McpAuthOptions } from "./auth.ts";
import type { Adapter, McpAuthInstance } from "./orgs.ts";
import type { ToolRunner } from "./run.ts";
import { serverFactory } from "./server.ts";

export async function connectTestClient(runner: ToolRunner, principal: Principal): Promise<Client> {
	const [here, there] = InMemoryTransport.createLinkedPair();
	const server = serverFactory({ runner, name: "test", version: "0.0.0" })(
		principal,
		"test-client",
	);
	await server.connect(there as never);
	const client = new Client({ name: "test-client", version: "0.0.0" });
	await client.connect(here);
	return client;
}

export interface SignInTestOptions {
	/** Answers requests in process, e.g. `(url, init) => app.request(url, init)` */
	fetch: (url: string, init?: RequestInit) => Response | Promise<Response>;
	auth: McpAuthInstance;
	authOptions: McpAuthOptions;
	/** The person's session, from `sessionCookie` of `@tatara/auth/testing` */
	cookie: string;
	/** Their organisation (`pick`), or its slug (`address`) */
	organizationId?: string;
	slug?: string;
}

const signingKeys = new WeakMap<object, Record<string, unknown>[]>();
/** Tests empty the database, but Better Auth looks for new keys only so often: put the first ones back. */
async function keepSigningKeys(auth: object, adapter: Adapter) {
	const stored = await adapter.findMany<Record<string, unknown>>({ model: "jwks", where: [] });
	if (stored.length) return void signingKeys.set(auth, stored);
	for (const data of signingKeys.get(auth) ?? []) {
		await adapter.create({ model: "jwks", data, forceAllowId: true });
	}
}

/** Connects as an AI product does: sign-in, the person's yes, then the official client. */
export async function connectThroughSignIn(
	o: SignInTestOptions,
): Promise<{ client: Client; accessToken: string; clientId: string }> {
	const { appUrl, authPath = "/api/auth", pages, orgs } = o.authOptions;
	const send = async (url: string | URL, init?: RequestInit) => o.fetch(String(url), init);
	const post = (path: string, body: object) =>
		send(`${appUrl}${authPath}${path}`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: appUrl, cookie: o.cookie },
			body: JSON.stringify(body),
		});
	const next = async (response: Response) => {
		const location = response.headers.get("location");
		if (location) return new URL(location, appUrl);
		const text = await response.text();
		if (!response.ok) throw new Error(`Sign-in stopped: ${response.status} ${text}`);
		return new URL((JSON.parse(text) as { url: string }).url, appUrl);
	};

	const clientId = `test-${crypto.randomUUID()}`;
	const redirectUrl = "http://localhost:4999/callback";
	const { adapter } = (await o.auth.$context) as { adapter: Adapter };
	await keepSigningKeys(o.auth, adapter);
	await adapter.create({
		model: "oauthClient",
		data: {
			clientId,
			name: "Test AI",
			redirectUris: [redirectUrl],
			grantTypes: ["authorization_code", "refresh_token"],
			responseTypes: ["code"],
			tokenEndpointAuthMethod: "none",
			applicationType: "native",
			createdAt: new Date(),
			updatedAt: new Date(),
		},
	});

	let tokens: Awaited<ReturnType<OAuthClientProvider["tokens"]>>;
	let verifier = "";
	let start: URL | undefined;
	const authProvider: OAuthClientProvider = {
		redirectUrl,
		clientMetadata: { redirect_uris: [redirectUrl], token_endpoint_auth_method: "none" },
		clientInformation: () => ({ client_id: clientId }),
		tokens: () => tokens,
		saveTokens: (given) => {
			tokens = given;
		},
		redirectToAuthorization: (url) => {
			start = url;
		},
		saveCodeVerifier: (value) => {
			verifier = value;
		},
		codeVerifier: () => verifier,
	};
	const address = orgs.mode === "address" ? `${appUrl}/c/${o.slug}/mcp` : `${appUrl}/mcp`;
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(address), { authProvider, fetch: send as never });

	const first = transport();
	await new Client({ name: "test", version: "1" }).connect(first).catch((err) => {
		if (!start) throw err;
	});
	if (!start) throw new Error("The server asked for no sign-in");
	const isPage = (url: URL, page?: string) => {
		const at = page ? new URL(page, appUrl) : undefined;
		return at !== undefined && url.origin === at.origin && url.pathname === at.pathname;
	};
	let at = await next(await send(start, { headers: { cookie: o.cookie }, redirect: "manual" }));
	if (isPage(at, pages.pickOrg)) {
		await post("/organization/set-active", { organizationId: o.organizationId });
		at = await next(
			await post("/oauth2/continue", { postLogin: true, oauth_query: at.search.slice(1) }),
		);
	}
	if (!isPage(at, pages.consent)) throw new Error(`Expected the permission page, got ${at}`);
	at = await next(
		await post("/oauth2/consent", {
			accept: true,
			oauth_query: at.search.slice(1),
			organizationId: o.organizationId,
		}),
	);
	await first.finishAuth(at.searchParams);

	const client = new Client({ name: "test", version: "1" });
	await client.connect(transport());
	await keepSigningKeys(o.auth, adapter);
	return { client, accessToken: tokens?.access_token ?? "", clientId };
}
