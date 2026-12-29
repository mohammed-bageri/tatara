import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Connection, startApp, type TestApp } from "../test/app.ts";

let app: TestApp;
beforeAll(async () => {
	app = await startApp({ mode: "address" });
});
afterAll(() => app.close());

const get = async (path: string, token?: string) =>
	fetch(`${app.url}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const tools = async (c: Connection) => (await c.client.listTools()).tools.map((t) => t.name);
const status = async (slug: string, token: string, headers = {}) =>
	(await app.send(`/c/${slug}/mcp`, token, headers)).status;
const member = (id: string) => app.db.member?.find((m) => m.id === id) as Record<string, unknown>;

describe("one address per company", () => {
	it("asks for sign-in and says where", async () => {
		const r = await app.send("/c/acme/mcp");
		expect([r.status, r.headers.get("www-authenticate")]).toEqual([
			401,
			expect.stringContaining("/.well-known/oauth-protected-resource/c/acme/mcp"),
		]);
	});

	it("knows only real companies, and stores nothing for others", async () => {
		const path = "/.well-known/oauth-protected-resource/c";
		expect((await get(`${path}/nope/mcp`)).status).toBe(404);
		expect((await app.send("/c/nope/mcp")).status).toBe(404);
		const [first, second] = await Promise.all([get(`${path}/acme/mcp`), get(`${path}/acme/mcp`)]);
		expect([first.status, second.status]).toEqual([200, 200]);
		expect(await first.json()).toMatchObject({
			resource: `${app.url}/c/acme/mcp`,
			authorization_servers: [`${app.url}/api/auth`],
			scopes_supported: ["note:read", "note:create"],
		});
		const rows = app.db.oauthResource?.map((r) => r.identifier);
		expect(rows?.filter((r) => String(r).includes("/c/"))).toEqual([`${app.url}/c/acme/mcp`]);
	});

	it("connects, acts as the person in that company, and nowhere else", async () => {
		const c = await app.connect("acme");
		expect(await tools(c)).toEqual(["list_notes", "create_note", "delete_note"]);
		await c.client.callTool({ name: "list_notes" });
		expect(app.calls.at(-1)).toEqual({ orgId: app.orgIds.acme });
		await c.client.callTool({ name: "create_note", arguments: { text: "x" } });
		expect(app.writes.at(-1)).toMatchObject({
			clientId: c.clientId,
			principal: {
				userId: app.users.sara,
				orgRole: "owner",
				claims: { email: "sara@example.test", connection: { clientId: c.clientId } },
			},
		});
		expect(await status("beta", c.token)).toBe(401);
		expect(await status("beta", c.token, { "x-org-id": app.orgIds.beta })).toBe(401);
		expect((await get("/api/me", c.token)).status).toBe(401);
	});

	it("keeps the company of the address when another tab switches company", async () => {
		const c = await app.connect("acme", {
			atConsent: async () => {
				await app.post(
					"/api/auth/organization/set-active",
					{ organizationId: app.orgIds.beta },
					"sara",
				);
			},
		});
		await c.client.callTool({ name: "list_notes" });
		expect(app.calls.at(-1)).toEqual({ orgId: app.orgIds.acme });
	});

	it("serves older clients", async () => {
		const c = await app.connect("acme");
		const r = await app.send(
			"/c/acme/mcp",
			c.token,
			{},
			{
				method: "initialize",
				params: {
					protocolVersion: "2025-06-18",
					capabilities: {},
					clientInfo: { name: "old", version: "1" },
				},
			},
		);
		expect(r.status).toBe(200);
		expect(await r.text()).toContain('"notes"');
	});

	it("gives a stranger no permission for the company", async () => {
		await expect(app.connect("acme", { as: "omar" })).rejects.toThrow(/not_a_member/);
		expect(app.db.oauthConsent?.filter((c) => c.userId === app.users.omar)).toEqual([]);
	});

	it("offers only the permissions the person gave", async () => {
		const c = await app.connect("acme", { scope: "note:read offline_access" });
		expect(await tools(c)).toEqual(["list_notes"]);
	});

	it("stays connected after the person signs out of the app", async () => {
		await app.addPerson("lea");
		app.addMember("lea", "acme");
		const c = await app.connect("acme", { as: "lea" });
		expect((await app.post("/api/auth/sign-out", {}, "lea")).status).toBe(200);
		expect(app.db.session?.filter((s) => s.userId === app.users.lea)).toEqual([]);
		expect(await status("acme", c.token)).toBe(200);
		expect((await app.refresh(c)).status).toBe(200);
	});

	it("lets nobody connect an AI product as someone they impersonate", async () => {
		await app.addPerson("imp");
		app.addMember("imp", "acme");
		const c = await app.connect("acme", { as: "imp" });
		const session = app.db.session?.find((s) => s.userId === app.users.imp);
		(session as Record<string, unknown>).impersonatedBy = app.users.sara;
		await expect(app.connect("acme", { as: "imp" })).rejects.toThrow(/impersonat/);
		// permission given earlier must not be a way in either
		await expect(app.connect("acme", { as: "imp", clientId: c.clientId })).rejects.toThrow(
			/impersonat/,
		);
	});

	it("takes the browser's session only, so a bearer token can't slip past that check", async () => {
		const token = String(app.db.session?.find((s) => s.userId === app.users.sara)?.token);
		for (const path of ["authorize?client_id=x", "consent", "continue"]) {
			const r = await fetch(`${app.url}/api/auth/oauth2/${path}`, {
				method: path.startsWith("auth") ? "GET" : "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				...(path.startsWith("auth") ? {} : { body: JSON.stringify({ accept: true }) }),
				redirect: "manual",
			});
			expect([path, r.status, await r.text()]).toEqual([
				path,
				400,
				expect.stringContaining("browser"),
			]);
		}
	});

	it("refuses a sign-in link that names two companies", async () => {
		const consents = app.db.oauthConsent?.length;
		await expect(
			app.connect("acme", {
				as: "omar",
				atConsent: async (q) => {
					const two = `${q}&resource=${encodeURIComponent(`${app.url}/c/beta/mcp`)}`;
					const r = await app.post(
						"/api/auth/oauth2/consent",
						{ accept: true, oauth_query: two },
						"sara",
					);
					expect(r.status).toBe(400);
				},
			}),
		).rejects.toThrow();
		expect(app.db.oauthConsent).toHaveLength(consents ?? 0);
	});

	it("does not follow an address to the company that has it now", async () => {
		const c = await app.connect("acme");
		await app.connect("beta", { clientId: c.clientId });
		const org = (id?: string) => app.db.organization?.find((o) => o.id === id) as { slug: string };
		const [acme, beta] = [org(app.orgIds.acme), org(app.orgIds.beta)];
		[acme.slug, beta.slug] = ["beta", "acme"];
		const now = await status("acme", c.token);
		const renewed = await app.refresh(c);
		[acme.slug, beta.slug] = ["acme", "beta"];
		expect([now, renewed.status]).toEqual([401, 400]);
		expect(await status("acme", c.token)).toBe(200);
	});

	it("uses the new role on the next call", async () => {
		const c = await app.connect("acme");
		member("sara-acme").role = "viewer";
		expect(await tools(c)).toEqual(["list_notes"]);
		expect(
			await c.client.callTool({ name: "create_note", arguments: { text: "x" } }),
		).toMatchObject({ isError: true });
		member("sara-acme").role = "owner";
	});

	it.each(["ban", "removed", "consent deleted", "slug given to another company"])(
		"%s: the next call is refused",
		async (change) => {
			const name = `p-${change.replaceAll(" ", "-")}`;
			await app.addPerson(name);
			app.addOrg(name);
			app.addMember(name, name);
			const c = await app.connect(name, { as: name });
			expect(await status(name, c.token)).toBe(200);
			const user = app.db.user?.find((u) => u.id === app.users[name]) as Record<string, unknown>;
			if (change === "ban") user.banned = true;
			else if (change === "removed") app.db.member?.pop();
			else if (change === "consent deleted")
				app.db.oauthConsent?.splice(
					app.db.oauthConsent.findIndex((r) => r.userId === user.id),
					1,
				);
			else {
				const org = app.db.organization?.find((o) => o.slug === name) as Record<string, unknown>;
				org.slug = "renamed";
				app.addOrg(name);
				app.orgIds[name] = "other";
				(app.db.organization?.at(-1) as Record<string, unknown>).id = "other";
				app.addMember(name, name);
			}
			const r = await app.send(`/c/${name}/mcp`, c.token);
			expect([r.status, r.headers.get("www-authenticate")]).toEqual([
				401,
				expect.stringContaining("resource_metadata="),
			]);
		},
	);
});

it("says at start which permission sign-in doesn't know", async () => {
	await expect(startApp({ mode: "none" }, undefined, true, ["note:read"])).rejects.toThrow(
		/create_note.*note:create/,
	);
});

describe("the sign-in server", () => {
	const metadata = async (a: TestApp) =>
		(await (
			await fetch(`${a.url}/.well-known/oauth-authorization-server/api/auth`)
		).json()) as Record<string, unknown>;

	it("announces published identity", async () => {
		expect(await metadata(app)).toMatchObject({
			client_id_metadata_document_supported: true,
			token_endpoint_auth_methods_supported: expect.arrayContaining(["none"]),
		});
	});

	it("does not register unknown clients by default, nor through a signed-in person", async () => {
		const strict = await startApp({ mode: "address" }, undefined, false);
		try {
			expect((await metadata(strict)).registration_endpoint).toBeUndefined();
			const body = {
				client_name: "x",
				redirect_uris: ["https://evil.test/cb"],
				token_endpoint_auth_method: "none",
			};
			for (const path of ["register", "create-client"]) {
				const r = await strict.post(`/api/auth/oauth2/${path}`, body, "sara");
				expect([path, r.ok]).toEqual([path, false]);
			}
			expect(strict.db.oauthClient).toEqual([]);
		} finally {
			await strict.close();
		}
	});
});

describe("one address for everyone", () => {
	it("works without companies", async () => {
		const plain = await startApp({ mode: "none" });
		try {
			const c = await plain.connect();
			await c.client.callTool({ name: "list_notes" });
			expect(plain.calls).toEqual([{ orgId: null }]);
		} finally {
			await plain.close();
		}
	});

	it("lets the person pick the company, and holds them to the one shown", async () => {
		const pick = await startApp({ mode: "pick" });
		try {
			const c = await pick.connect(undefined, { choose: "beta" });
			await c.client.callTool({ name: "list_notes" });
			expect(pick.calls).toEqual([{ orgId: pick.orgIds.beta }]);
			const other = { organizationId: pick.orgIds.acme };
			await expect(
				pick.connect(undefined, {
					choose: "acme",
					atConsent: async () => {
						await pick.post(
							"/api/auth/organization/set-active",
							{ organizationId: pick.orgIds.beta },
							"sara",
						);
					},
				}),
			).rejects.toThrow(/organization_changed/);
			await expect(pick.connect(undefined, { choose: "beta", consentBody: other })).rejects.toThrow(
				/organization_changed/,
			);
		} finally {
			await pick.close();
		}
	});
});
