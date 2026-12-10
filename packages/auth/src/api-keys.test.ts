import { createApp, ForbiddenError, type HttpEnv, handleErrors } from "@tatara/http";
import type { MiddlewareHandler } from "hono";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import {
	type AuthEnv,
	apiKeyRoutes,
	createApiKeys,
	memoryApiKeyStore,
	type Principal,
	principalMiddleware,
} from "./index.ts";

const logger = pino({ level: "silent" });

describe("createApiKeys", () => {
	it("stores only a hash and verifies the key it handed out", async () => {
		const store = memoryApiKeyStore();
		const keys = createApiKeys({ store });
		const { key, apiKey } = await keys.create({
			orgId: "o1",
			name: "ci",
			scopes: ["note:read"],
			createdBy: "u1",
		});
		expect(key).toMatch(/^tk_[a-z2-9]{16}_[\w-]{43}$/);
		const row = store.rows.get(apiKey.id);
		expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
		// the secret is base64url, so it can hold "_" itself
		expect(JSON.stringify(row)).not.toContain(key.split("_").slice(2).join("_"));
		expect((await keys.verify(key))?.id).toBe(apiKey.id);
		// a different last character: 1 key in 16 already ends in "A"
		expect(await keys.verify(`${key.slice(0, -1)}${key.endsWith("A") ? "E" : "A"}`)).toBeNull();
		expect(await keys.verify("tk_nope")).toBeNull();
	});

	it("refuses revoked and expired keys, and touches lastUsedAt at most once per window", async () => {
		const store = memoryApiKeyStore();
		const keys = createApiKeys({ store, touchEveryMs: 60_000 });
		const live = await keys.create({ orgId: "o1", name: "a", scopes: [], createdBy: "u1" });
		await keys.verify(live.key);
		await new Promise((r) => setTimeout(r, 0));
		const first = store.rows.get(live.apiKey.id)?.lastUsedAt;
		expect(first).toBeInstanceOf(Date);
		await keys.verify(live.key);
		await new Promise((r) => setTimeout(r, 0));
		expect(store.rows.get(live.apiKey.id)?.lastUsedAt).toBe(first);

		expect(await keys.revoke("other-org", live.apiKey.id)).toBe(false);
		expect(await keys.revoke("o1", live.apiKey.id)).toBe(true);
		expect(await keys.verify(live.key)).toBeNull();

		const expired = await keys.create({
			orgId: "o1",
			name: "b",
			scopes: [],
			createdBy: "u1",
			expiresAt: new Date(Date.now() - 1),
		});
		expect(await keys.verify(expired.key)).toBeNull();
	});

	it("resolves Bearer and x-api-key to an org-bound service principal with its scopes", async () => {
		const keys = createApiKeys({ store: memoryApiKeyStore() });
		const { key } = await keys.create({
			orgId: "o1",
			name: "ci",
			scopes: ["note:read"],
			createdBy: "u1",
		});
		const app = createApp<HttpEnv & AuthEnv>({ logger, bodyLimitBytes: 1024 });
		app.use(principalMiddleware([keys.resolver]) as MiddlewareHandler);
		app.get("/me", (c) => c.json(c.get("principal" as never) ?? null));
		for (const headers of [{ authorization: `Bearer ${key}` }, { "x-api-key": key }] as Record<
			string,
			string
		>[]) {
			const me = (await (await app.request("/me", { headers })).json()) as Principal;
			expect(me).toMatchObject({
				kind: "service",
				orgId: "o1",
				orgs: ["o1"],
				scopes: ["note:read"],
			});
		}
		// a session token or JWT is not this resolver's
		const other = await app.request("/me", { headers: { authorization: "Bearer eyJhbGciOi" } });
		expect(await other.json()).toBeNull();
	});
});

describe("apiKeyRoutes", () => {
	function setup(principal: Principal) {
		const keys = createApiKeys({ store: memoryApiKeyStore() });
		const app = createApp<HttpEnv & AuthEnv>({ logger, bodyLimitBytes: 4096 });
		app.use(async (c, next) => {
			c.set("principal" as never, principal as never);
			await next();
		});
		const deny: MiddlewareHandler = async (c, next) => {
			if (c.req.header("x-deny")) throw new ForbiddenError();
			await next();
		};
		app.route(
			"/api-keys",
			apiKeyRoutes(keys, {
				read: deny,
				manage: deny,
				orgOf: (p) => p.orgId ?? "default",
				refusedScopes: (_p, scopes) => scopes.filter((s) => s.startsWith("role:")),
			}),
		);
		handleErrors(app);
		const post = (body: object, headers: Record<string, string> = {}) =>
			app.request("/api-keys", {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
			});
		return { app, post, keys };
	}
	const user: Principal = { userId: "u1", orgId: "o1", roles: [], kind: "user", claims: {} };

	it("creates (secret once), lists without hashes and revokes", async () => {
		const { app, post, keys } = setup(user);
		const created = await post({ name: "ci", scopes: ["note:read"], expiresInDays: 30 });
		expect(created.status).toBe(201);
		const { data } = (await created.json()) as { data: { key: string; apiKey: { id: string } } };
		expect((await keys.verify(data.key))?.orgId).toBe("o1");

		const list = (await (await app.request("/api-keys")).json()) as { data: object[] };
		expect(list.data).toHaveLength(1);
		expect(JSON.stringify(list.data)).not.toContain("hash");
		expect(JSON.stringify(list.data)).not.toContain(data.key);

		expect((await app.request(`/api-keys/${data.apiKey.id}`, { method: "DELETE" })).status).toBe(
			200,
		);
		expect((await app.request(`/api-keys/${data.apiKey.id}`, { method: "DELETE" })).status).toBe(
			404,
		);
		expect(await keys.verify(data.key)).toBeNull();
	});

	it("refuses scopes the caller can't hand out, keys making keys, and callers without the permission", async () => {
		const refused = await setup(user).post({ name: "x", scopes: ["role:update"] });
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({
			code: "INVALID_SCOPES",
			details: { scopes: ["role:update"] },
		});
		const service = await setup({ ...user, kind: "service" }).post({ name: "x", scopes: ["a:b"] });
		expect(service.status).toBe(403);
		const denied = await setup(user).post({ name: "x", scopes: ["a:b"] }, { "x-deny": "1" });
		expect(denied.status).toBe(403);
	});
});
