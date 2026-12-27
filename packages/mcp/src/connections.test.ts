import { currentPrincipal, requireAuth } from "@tatara/auth";
import { ForbiddenError } from "@tatara/http";
import { createMiddleware } from "hono/factory";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { type Connection as Connected, startApp, type TestApp } from "../test/app.ts";
import { type Connection, connectionRoutes, createConnections } from "./index.ts";

let app: TestApp;
let connections: ReturnType<typeof createConnections>;
const ended: [string, string][] = [];
beforeAll(async () => {
	app = await startApp(
		{ mode: "address" },
		(hono, { auth, attachPrincipal, requireOrg }, authOptions) => {
			connections = createConnections({ auth, authOptions });
			const manage = createMiddleware(async (c, next) => {
				if (currentPrincipal(c as never).orgRole !== "owner") throw new ForbiddenError();
				await next();
			});
			hono.route(
				"/api/connections",
				connectionRoutes(connections, {
					use: [attachPrincipal, requireAuth()],
					org: requireOrg(),
					manage,
					onDisconnect: async (c: Connection, by) => {
						ended.push([c.userId, by.userId]);
					},
				}) as never,
			);
		},
	);
	app.addMember("omar", "acme", "viewer");
});
afterAll(() => app.close());

let acme: Connected;
let beta: Connected;
let omars: Connected;
beforeEach(async () => {
	acme ??= await app.connect("acme");
	beta ??= await app.connect("beta", { clientId: acme.clientId });
	omars ??= await app.connect("acme", { as: "omar" });
});

const ask = async (method: string, path: string, who: string, slug = "acme", body?: unknown) => {
	const r = await fetch(`${app.url}/api/connections${path}`, {
		method,
		headers: {
			cookie: app.cookies[who] ?? "",
			"x-org-id": app.orgIds[slug] ?? "",
			"content-type": "application/json",
		},
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	return {
		status: r.status,
		body: r.status === 204 ? null : ((await r.json()) as { data?: unknown }).data,
	};
};
const list = async (who: string, slug = "acme", path = "") =>
	(await ask("GET", path, who, slug)).body as unknown as Connection[];
const works = async (c: Connected, slug: string) =>
	(await app.send(`/c/${slug}/mcp`, c.token)).status;

it("lists a person's connected apps in this company", async () => {
	expect(await list("sara")).toEqual([
		{
			id: expect.any(String),
			userId: app.users.sara,
			clientId: acme.clientId,
			clientName: "Test AI",
			clientHost: "localhost:4999",
			permissions: ["note:read", "note:create"],
			connectedAt: expect.any(String),
		},
	]);
	expect(await list("sara", "beta")).toHaveLength(1);
});

it("shows an admin everyone's, and nobody else", async () => {
	expect((await list("sara", "acme", "/org")).map((c) => c.userId).sort()).toEqual(
		[app.users.sara, app.users.omar].sort(),
	);
	expect((await ask("GET", "/org", "omar")).status).toBe(403);
	const [saras] = await list("sara");
	expect((await ask("DELETE", `/org/${saras?.id}`, "omar")).status).toBe(403);
});

it("can't end someone else's, nor one of another company", async () => {
	const [omarsOne] = await list("omar");
	const [betas] = await list("sara", "beta");
	expect((await ask("DELETE", `/${omarsOne?.id}`, "sara")).status).toBe(404);
	expect((await ask("DELETE", `/${betas?.id}`, "sara")).status).toBe(404);
	expect((await ask("DELETE", `/org/${betas?.id}`, "sara")).status).toBe(404);
	expect([await works(omars, "acme"), await works(beta, "beta")]).toEqual([200, 200]);
});

it("does not answer the connected app itself", async () => {
	const r = await fetch(`${app.url}/api/connections`, {
		headers: { authorization: `Bearer ${acme.token}` },
	});
	expect(r.status).toBe(401);
});

it("says what a sign-in is for, from the signed link only", async () => {
	let query = "";
	const stop = async (q: string) => {
		query = q;
		throw new Error("stopped");
	};
	await app.addPerson("lina");
	await expect(app.connect("acme", { as: "lina", atConsent: stop })).rejects.toThrow("stopped");
	const request = { oauth_query: query };
	const stranger = await ask("POST", "/request", "lina", "none", request);
	expect(stranger).toMatchObject({ status: 200, body: { allowed: false, organization: null } });
	app.addMember("lina", "acme");
	expect((await ask("POST", "/request", "lina", "none", request)).body).toEqual({
		clientName: "Test AI",
		clientHost: "localhost:4999",
		redirectHost: "localhost:4999",
		organization: { id: app.orgIds.acme, name: "acme" },
		permissions: ["note:read", "note:create"],
		allowed: true,
	});
	const changed = { oauth_query: query.replace("acme", "beta") };
	expect((await ask("POST", "/request", "lina", "none", changed)).status).toBe(400);
});

it("ends calls and renewal at once, for this company only, and nothing old comes back", async () => {
	const [mine] = await list("sara");
	expect((await ask("DELETE", `/${mine?.id}`, "sara")).status).toBe(204);
	expect(ended).toEqual([[app.users.sara, app.users.sara]]);
	expect([await works(acme, "acme"), await works(beta, "beta")]).toEqual([401, 200]);
	expect((await app.refresh(acme)).status).toBe(400);
	expect((await app.refresh(beta)).status).toBe(200);
	expect((await ask("DELETE", `/${mine?.id}`, "sara")).status).toBe(404);

	await new Promise((ok) => setTimeout(ok, 1100)); // tokens count whole seconds
	let asked = false;
	const again = await app.connect("acme", {
		clientId: acme.clientId,
		atConsent: async () => {
			asked = true;
		},
	});
	expect(asked).toBe(true);
	expect([await works(again, "acme"), await works(acme, "acme")]).toEqual([200, 401]);
	acme = again;
});

it("ends a sign-in whose code was not used yet", async () => {
	const codes = () => app.db.verification?.filter((v) => String(v.value).includes("code"));
	const before = codes()?.length ?? 0;
	await expect(app.connect("acme", { clientId: acme.clientId, keepCode: true })).rejects.toThrow(
		"code kept",
	);
	expect(codes()).toHaveLength(before + 1);
	const [mine] = await list("sara");
	await ask("DELETE", `/${mine?.id}`, "sara");
	expect(codes()).toHaveLength(before);
});

it("lets an admin end another person's", async () => {
	const [omarsOne] = await list("omar");
	expect((await ask("DELETE", `/org/${omarsOne?.id}`, "sara")).status).toBe(204);
	expect(await works(omars, "acme")).toBe(401);
	expect(ended.at(-1)).toEqual([app.users.omar, app.users.sara]);
});
