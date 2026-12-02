import { createRoute } from "@hono/zod-openapi";
import { type AuthEnv, type Principal, principalMiddleware } from "@tatara/auth";
import { createCache, memoryStore } from "@tatara/cache";
import { createApp, createRouter, type HttpEnv, handleErrors } from "@tatara/http";
import { pino } from "pino";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
	createEntitlements,
	type DeniedEvent,
	defineEntitlements,
	deniedResources,
	type Entitlements,
	entitlementAdminRoutes,
	entitlementRoutes,
	type FeatureKeysOf,
	type LimitKeysOf,
	mergeEntitlements,
} from "./index.ts";
import { memoryEntitlementsStore } from "./testing.ts";
import type { EntitlementsStore } from "./types.ts";

let projects = 0;
const recruiting = defineEntitlements({
	features: {
		recruitment: { label: "Recruitment", resources: ["job", "candidate"] },
		careers_page: { label: "Careers page", default: true, resources: ["job"] },
	},
});
const core = defineEntitlements({
	limits: {
		seats: { label: "Seats", default: null },
		projects: { label: "Projects", usage: () => projects },
	},
});
type Slices = typeof recruiting | typeof core;
type F = FeatureKeysOf<Slices>;
type L = LimitKeysOf<Slices>;
const catalog = mergeEntitlements(recruiting, core);

interface Env extends HttpEnv {
	Variables: HttpEnv["Variables"] & AuthEnv["Variables"];
}

let store: EntitlementsStore;
let ent: Entitlements<F, L>;
beforeEach(() => {
	projects = 0;
	store = memoryEntitlementsStore();
	ent = createEntitlements<F, L>({ store, catalog });
});

const who = (orgId: string | null): Principal => ({
	userId: "u1",
	orgId,
	roles: [],
	kind: "user",
	claims: {},
});

function app(e: Entitlements<F, L> = ent) {
	const app = createApp<Env>({
		logger: pino({ level: "silent" }),
		cors: { origins: [] },
		bodyLimitBytes: 10_000,
		defaults: { principal: null },
	});
	app.use(
		principalMiddleware<Env>([
			(c) => {
				const org = c.req.header("x-org");
				return org === undefined ? null : who(org || null);
			},
		]),
	);
	const router = createRouter<Env>();
	router.openapi(
		createRoute({
			method: "get",
			path: "/jobs",
			middleware: [e.requireFeature("recruitment")] as const,
			responses: { 200: { description: "ok" } },
		}),
		(c) => {
			expectTypeOf(c.get("principal")).toEqualTypeOf<Principal | null>();
			return c.json({ ok: true }, 200);
		},
	);
	router.openapi(
		createRoute({
			method: "post",
			path: "/projects",
			middleware: [e.enforceLimit("projects")] as const,
			responses: { 201: { description: "created" } },
		}),
		(c) => c.json({ ok: true }, 201),
	);
	router.openapi(
		createRoute({
			method: "post",
			path: "/members",
			middleware: [
				e.enforceLimit("seats", { count: (c) => Number(c.req.header("x-used")) }),
			] as const,
			responses: { 201: { description: "created" } },
		}),
		(c) => c.json({ ok: true }, 201),
	);
	app.route("/", router);
	app.route("/entitlements", entitlementRoutes<Env>(e));
	app.route("/admin/entitlements", entitlementAdminRoutes<Env>(e));
	handleErrors(app);
	return app;
}

describe("catalog", () => {
	it("refuses a key declared twice, across features and limits", () => {
		const again = defineEntitlements({ limits: { recruitment: {} } });
		expect(() => mergeEntitlements(recruiting, again)).toThrow(/declared twice/);
	});

	it("types the keys of every slice", () => {
		expectTypeOf<F>().toEqualTypeOf<"recruitment" | "careers_page">();
		expectTypeOf<L>().toEqualTypeOf<"seats" | "projects">();
		// @ts-expect-error a limit is not a feature
		expect(() => ent.requireFeature("seats")).toThrow(/not a feature/);
	});

	it("names the resources of features the org lacks, unless another feature owns them too", () => {
		expect(deniedResources(catalog, ["careers_page"])).toEqual(new Set(["candidate"]));
		expect(deniedResources(catalog, [])).toEqual(new Set(["job", "candidate"]));
	});
});

describe("resolution", () => {
	it("falls back to the catalog defaults without a plan", async () => {
		expect(await ent.effective("o1")).toEqual({
			orgId: "o1",
			plan: null,
			features: ["careers_page"],
			limits: { seats: null, projects: 0 },
			validUntil: null,
		});
	});

	it("applies the org's plan, and an override wins over it", async () => {
		await ent.setPlanGrant("pro", { key: "recruitment" });
		await ent.setPlanGrant("pro", { key: "projects", limit: 10 });
		await ent.setPlanGrant("pro", { key: "careers_page", enabled: false });
		await ent.setOrgPlan("o1", "pro");
		expect(await ent.hasFeature("o1", "recruitment")).toBe(true);
		expect(await ent.hasFeature("o1", "careers_page")).toBe(false);
		expect(await ent.limitOf("o1", "projects")).toBe(10);

		await ent.setOverride("o1", { key: "recruitment", enabled: false });
		await ent.setOverride("o1", { key: "projects", limit: 25 });
		expect(await ent.hasFeature("o1", "recruitment")).toBe(false);
		expect(await ent.limitOf("o1", "projects")).toBe(25);
		expect(await ent.hasFeature("o2", "recruitment")).toBe(false);
	});

	it("counts a disabled limit as 0 and a null limit as unlimited", async () => {
		await ent.setOverride("o1", { key: "seats", enabled: false });
		await ent.setOverride("o1", { key: "projects", limit: null });
		expect((await ent.effective("o1")).limits).toEqual({ seats: 0, projects: null });
	});

	it("ignores an expired override, and stops serving a cached one once it expires", async () => {
		await ent.setOverride("o1", { key: "recruitment", expiresAt: new Date(Date.now() - 1000) });
		expect(await ent.hasFeature("o1", "recruitment")).toBe(false);
		vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
		try {
			await ent.setOverride("o1", { key: "recruitment", expiresAt: new Date(Date.now() + 5000) });
			expect(await ent.hasFeature("o1", "recruitment")).toBe(true);
			vi.setSystemTime(Date.now() + 6000);
			expect(await ent.hasFeature("o1", "recruitment")).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("takes the plan from planOf, then defaultPlan", async () => {
		await store.setPlanGrant("free", { key: "projects", enabled: true, limit: 3 });
		await store.setPlanGrant("pro", { key: "projects", enabled: true, limit: 30 });
		const subscribed = createEntitlements<F, L>({
			store,
			catalog,
			planOf: (orgId) => (orgId === "paying" ? "pro" : null),
			defaultPlan: "free",
		});
		expect(await subscribed.limitOf("paying", "projects")).toBe(30);
		expect(await subscribed.limitOf("other", "projects")).toBe(3);
	});

	it("rejects unknown keys and limits on features", async () => {
		await expect(ent.setOverride("o1", { key: "nope" })).rejects.toMatchObject({
			code: "UNKNOWN_ENTITLEMENT",
		});
		await expect(ent.setPlanGrant("pro", { key: "recruitment", limit: 3 })).rejects.toMatchObject({
			code: "INVALID_ENTITLEMENT",
		});
		await expect(ent.setPlanGrant("pro", { key: "seats", limit: -1 })).rejects.toMatchObject({
			code: "INVALID_ENTITLEMENT",
		});
	});

	it("filters orgs by feature, for jobs", async () => {
		await ent.setOverride("a", { key: "recruitment" });
		expect(await ent.orgsWithFeature(["a", "b"], "recruitment")).toEqual(["a"]);
	});

	it("explains each key's source", async () => {
		await ent.setPlanGrant("pro", { key: "projects", limit: 5 });
		await ent.setOrgPlan("o1", "pro");
		await ent.setOverride("o1", { key: "recruitment", note: "trial" });
		const view = await ent.describe("o1");
		const byKey = Object.fromEntries(view.entitlements.map((e) => [e.key, e]));
		expect(view.plan).toBe("pro");
		expect(byKey.recruitment).toMatchObject({ enabled: true, source: "override" });
		expect(byKey.recruitment?.override?.note).toBe("trial");
		expect(byKey.projects).toMatchObject({ kind: "limit", limit: 5, source: "plan" });
		expect(byKey.seats).toMatchObject({ limit: null, source: "default" });
	});
});

describe("cache", () => {
	it("serves cached values until a change invalidates them", async () => {
		const spy = vi.spyOn(store, "listOverrides");
		await ent.effective("o1");
		await ent.effective("o1");
		expect(spy).toHaveBeenCalledTimes(1);
		await ent.setOverride("o1", { key: "recruitment" });
		expect(await ent.hasFeature("o1", "recruitment")).toBe(true);
	});

	it("invalidates every process through the shared cache, also when a plan changes", async () => {
		const shared = createCache(memoryStore());
		const a = createEntitlements<F, L>({ store, catalog, sharedCache: shared, localCacheTtlMs: 1 });
		const b = createEntitlements<F, L>({ store, catalog, sharedCache: shared, localCacheTtlMs: 1 });
		await a.setOrgPlan("o1", "pro");
		expect(await b.hasFeature("o1", "recruitment")).toBe(false);
		await a.setPlanGrant("pro", { key: "recruitment" });
		await new Promise((r) => setTimeout(r, 5));
		expect(await b.hasFeature("o1", "recruitment")).toBe(true);
		await a.setOverride("o1", { key: "recruitment", enabled: false });
		await new Promise((r) => setTimeout(r, 5));
		expect(await b.hasFeature("o1", "recruitment")).toBe(false);
	});

	it("reads the store when the shared cache fails", async () => {
		const broken = createCache(memoryStore());
		broken.get = async () => {
			throw new Error("down");
		};
		const onCacheError = vi.fn();
		const e = createEntitlements<F, L>({ store, catalog, sharedCache: broken, onCacheError });
		await store.setOrgPlan("o1", "pro");
		await store.setPlanGrant("pro", { key: "recruitment", enabled: true, limit: null });
		expect(await e.hasFeature("o1", "recruitment")).toBe(true);
		expect(onCacheError).toHaveBeenCalled();
	});
});

describe("middleware", () => {
	it("refuses a feature the org lacks with 403 ENTITLEMENT_FEATURE_DENIED", async () => {
		const res = await app().request("/jobs", { headers: { "x-org": "o1" } });
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({
			code: "ENTITLEMENT_FEATURE_DENIED",
			details: { feature: "recruitment" },
		});
		await ent.setOverride("o1", { key: "recruitment" });
		expect((await app().request("/jobs", { headers: { "x-org": "o1" } })).status).toBe(200);
	});

	it("needs a principal, and an org unless single-tenant", async () => {
		expect((await app().request("/jobs")).status).toBe(401);
		const noOrg = await app().request("/jobs", { headers: { "x-org": "" } });
		expect(noOrg.status).toBe(400);
		expect(await noOrg.json()).toMatchObject({ code: "ORG_REQUIRED" });
		const single = createEntitlements<F, L>({ store, catalog, singleTenant: "default" });
		await single.setOverride("default", { key: "recruitment" });
		expect((await app(single).request("/jobs", { headers: { "x-org": "" } })).status).toBe(200);
	});

	it("blocks at the limit with 403 ENTITLEMENT_LIMIT_EXCEEDED, counting with the catalog's usage", async () => {
		await ent.setOverride("o1", { key: "projects", limit: 2 });
		projects = 1;
		const post = () => app().request("/projects", { method: "POST", headers: { "x-org": "o1" } });
		expect((await post()).status).toBe(201);
		projects = 2;
		const res = await post();
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({
			code: "ENTITLEMENT_LIMIT_EXCEEDED",
			details: { limit: "projects", max: 2, used: 2 },
		});
	});

	it("uses the route's count, and skips counting when unlimited", async () => {
		const post = (used: string) =>
			app().request("/members", { method: "POST", headers: { "x-org": "o1", "x-used": used } });
		expect((await post("1000")).status).toBe(201);
		await ent.setOverride("o1", { key: "seats", limit: 3 });
		expect((await post("2")).status).toBe(201);
		expect((await post("3")).status).toBe(403);
	});

	it("reports but lets through when enforcement is off", async () => {
		const denied: DeniedEvent[] = [];
		const dark = createEntitlements<F, L>({
			store,
			catalog,
			enforce: false,
			onDenied: (e) => denied.push(e),
		});
		expect((await app(dark).request("/jobs", { headers: { "x-org": "o1" } })).status).toBe(200);
		expect(denied).toEqual([{ kind: "feature", orgId: "o1", key: "recruitment", enforced: false }]);
	});

	it("refuses a limit without a way to count it", () => {
		const bare = createEntitlements<F, L>({ store, catalog });
		expect(() => bare.enforceLimit("seats")).toThrow(/needs a count/);
	});
});

describe("routes", () => {
	it("serves the caller's entitlements and the catalog", async () => {
		await ent.setOverride("o1", { key: "projects", limit: 4 });
		const me = await app().request("/entitlements/me", { headers: { "x-org": "o1" } });
		expect(me.status).toBe(200);
		expect((await me.json()).data).toEqual({
			orgId: "o1",
			plan: null,
			features: ["careers_page"],
			limits: { seats: null, projects: 4 },
		});
		const cat = await app().request("/entitlements/catalog", { headers: { "x-org": "o1" } });
		const body = (await cat.json()).data as {
			features: { key: string }[];
			limits: { key: string }[];
		};
		expect(body.features.map((f) => f.key)).toEqual(["recruitment", "careers_page"]);
		expect(body.limits.map((l) => l.key)).toEqual(["seats", "projects"]);
		expect((await app().request("/entitlements/me")).status).toBe(401);
	});

	it("manages plans, org plans and overrides", async () => {
		const a = app();
		const send = (method: string, path: string, body?: unknown) =>
			a.request(`/admin/entitlements${path}`, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
		expect((await send("PUT", "/plans/pro/grants/recruitment", {})).status).toBe(200);
		expect((await send("PUT", "/plans/pro/grants/nope", {})).status).toBe(400);
		expect((await send("PUT", "/orgs/o1/plan", { plan: "pro" })).status).toBe(200);
		expect(await ent.hasFeature("o1", "recruitment")).toBe(true);
		const expiresAt = new Date(Date.now() + 60_000).toISOString();
		const set = await send("PUT", "/orgs/o1/overrides/projects", { limit: 9, expiresAt });
		expect(set.status).toBe(200);
		expect((await set.json()).data).toMatchObject({ key: "projects", limit: 9, expiresAt });
		const view = await (await send("GET", "/orgs/o1")).json();
		expect(view.data.entitlements).toContainEqual(
			expect.objectContaining({ key: "projects", limit: 9, source: "override" }),
		);
		expect((await (await send("GET", "/plans")).json()).data).toEqual([
			{ plan: "pro", grants: [{ key: "recruitment", enabled: true, limit: null }] },
		]);
		expect((await send("DELETE", "/orgs/o1/overrides/projects")).status).toBe(204);
		expect((await send("DELETE", "/orgs/o1/overrides/projects")).status).toBe(404);
		expect((await send("DELETE", "/plans/pro/grants/recruitment")).status).toBe(204);
		expect(await ent.hasFeature("o1", "recruitment")).toBe(false);
	});
});
