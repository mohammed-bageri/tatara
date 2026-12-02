import { type AuthEnv, type Principal, principalMiddleware } from "@tatara/auth";
import { createApp, type HttpEnv, handleErrors } from "@tatara/http";
import { createMiddleware } from "hono/factory";
import { pino } from "pino";
import { beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import {
	type Audit,
	type AuditActionsOf,
	actorOf,
	auditRoutes,
	authzAuditActions,
	createAudit,
	defineAuditActions,
	fromAuthzChange,
	mergeAuditActions,
	SYSTEM_ACTOR,
} from "./index.ts";
import { memoryAuditStore } from "./testing.ts";

const projects = defineAuditActions({
	"projects.created": { label: "Project created", target: "project" },
	"projects.deleted": { label: "Project deleted", target: "project" },
});
const billing = defineAuditActions({ "billing.invoice_paid": { label: "Invoice paid" } });
type Action = AuditActionsOf<typeof projects | typeof billing>;
const catalog = mergeAuditActions(projects, billing);

const who = (userId: string, orgId: string | null = "org-1"): Principal => ({
	userId,
	orgId,
	roles: [],
	kind: "user",
	claims: {},
});

let clock: number;
let store: ReturnType<typeof memoryAuditStore>;
let log: Audit<Action>;
beforeEach(() => {
	clock = Date.parse("2026-01-01T00:00:00Z");
	store = memoryAuditStore();
	log = createAudit<Action>({ store, catalog, now: () => new Date(clock) });
});

describe("catalog", () => {
	it("types action names and refuses duplicates and bad names", () => {
		expectTypeOf<Action>().toEqualTypeOf<
			"projects.created" | "projects.deleted" | "billing.invoice_paid"
		>();
		expect(() => mergeAuditActions(projects, projects)).toThrow(/declared twice/);
		expect(() => defineAuditActions({ Created: {} })).toThrow(/<module>.<action>/);
	});
});

describe("audit()", () => {
	it("writes through the executor it is given, else on its own", async () => {
		const seen: unknown[] = [];
		const audit = createAudit({
			store: { ...store, insert: async (_r, executor) => void seen.push(executor) },
		});
		const tx = { tx: true };
		await audit.audit(tx, { orgId: "o", actor: null, action: "a.b" });
		await audit.audit({ orgId: "o", actor: null, action: "a.b" });
		expect(seen).toEqual([tx, undefined]);
	});

	it("takes the actor from a principal, an actor or null", async () => {
		await log.audit({ orgId: "org-1", actor: who("u1"), action: "projects.created" });
		await log.audit({
			orgId: "org-1",
			actor: { ...who("svc"), kind: "service" },
			action: "projects.created",
		});
		await log.audit({ orgId: "org-1", actor: null, action: "projects.created" });
		expect(store.rows.map((r) => [r.actorKind, r.actorId])).toEqual([
			["user", "u1"],
			["service", "svc"],
			["system", null],
		]);
		expect(actorOf(null)).toEqual(SYSTEM_ACTOR);
	});

	it("refuses an action outside the catalog and an entry without org", async () => {
		await expect(
			log.audit({ orgId: "org-1", actor: null, action: "nope.done" as Action }),
		).rejects.toThrow(/not in the catalog/);
		await expect(log.audit({ orgId: "", actor: null, action: "projects.created" })).rejects.toThrow(
			/orgId/,
		);
	});

	it("drops a second entry with the org's same dedupe key", async () => {
		const entry = {
			orgId: "org-1",
			actor: null,
			action: "projects.created",
			dedupeKey: "e1",
		} as const;
		await log.audit(entry);
		await log.audit(entry);
		await log.audit({ ...entry, orgId: "org-2" });
		expect(store.rows).toHaveLength(2);
	});
});

describe("list()", () => {
	beforeEach(async () => {
		for (let i = 0; i < 5; i++) {
			clock += 1000;
			await log.audit({
				orgId: "org-1",
				actor: who(i % 2 ? "u1" : "u2"),
				action: i === 4 ? "billing.invoice_paid" : "projects.created",
				target: { kind: "project", id: `p${i}` },
				summary: { en: `Project ${i}`, ar: `مشروع ${i}` },
			});
		}
		await log.audit({ orgId: "org-2", actor: null, action: "projects.created" });
	});

	it("pages newest first with a cursor, in the org only", async () => {
		const first = await log.list("org-1", { limit: 2 });
		expect(first.items.map((r) => r.targetId)).toEqual(["p4", "p3"]);
		expect(first.nextCursor).toEqual(expect.any(String));
		const second = await log.list("org-1", { limit: 2, cursor: first.nextCursor as string });
		expect(second.items.map((r) => r.targetId)).toEqual(["p2", "p1"]);
		const last = await log.list("org-1", { limit: 2, cursor: second.nextCursor as string });
		expect(last.items.map((r) => r.targetId)).toEqual(["p0"]);
		expect(last.nextCursor).toBeNull();
		await expect(log.list("org-1", { cursor: "garbage" })).rejects.toMatchObject({
			code: "INVALID_CURSOR",
		});
	});

	it("filters by actor, action prefix, target and time", async () => {
		const ids = async (q: Parameters<typeof log.list>[1]) =>
			(await log.list("org-1", q)).items.map((r) => r.targetId);
		expect(await ids({ actorId: "u1" })).toEqual(["p3", "p1"]);
		expect(await ids({ actions: ["billing.*"] })).toEqual(["p4"]);
		expect(await ids({ actions: ["projects.created"], targetId: "p0" })).toEqual(["p0"]);
		const t0 = Date.parse("2026-01-01T00:00:00Z");
		expect(await ids({ from: new Date(t0 + 2000), to: new Date(t0 + 4000) })).toEqual(["p2", "p1"]);
	});
});

describe("purge()", () => {
	it("removes entries older than the retention period, in batches", async () => {
		const short = createAudit({ store, retentionDays: 30, now: () => new Date(clock) });
		for (let i = 0; i < 5; i++) await short.audit({ orgId: "o", actor: null, action: "a.old" });
		clock += 31 * 86_400_000;
		await short.audit({ orgId: "o", actor: null, action: "a.new" });
		expect(await short.purge({ batchSize: 2 })).toBe(5);
		expect(store.rows.map((r) => r.action)).toEqual(["a.new"]);
		const forever = createAudit({ store, retentionDays: null });
		expect(await forever.purge()).toBe(0);
	});
});

describe("fromAuthzChange", () => {
	it("maps authz changes to audit entries in the authz catalog", () => {
		const role = fromAuthzChange({
			orgId: "o",
			actorId: "u1",
			targetUserId: null,
			changeType: "role_created",
			after: { id: "r1", key: "editor" },
		});
		expect(role).toMatchObject({
			action: "authz.role_created",
			actor: { kind: "user", id: "u1" },
			target: { kind: "role", id: "r1" },
		});
		expect(Object.hasOwn(authzAuditActions, role.action)).toBe(true);
		const system = fromAuthzChange({
			orgId: "o",
			actorId: "system",
			targetUserId: "u2",
			changeType: "member_removed",
		});
		expect(system).toMatchObject({ actor: SYSTEM_ACTOR, target: { kind: "user", id: "u2" } });
	});
});

interface Env extends HttpEnv {
	Variables: HttpEnv["Variables"] & AuthEnv["Variables"];
}

describe("auditRoutes", () => {
	function app() {
		const app = createApp<Env>({
			logger: pino({ level: "silent" }),
			cors: { origins: [] },
			bodyLimitBytes: 10_000,
			defaults: { principal: null },
		});
		app.use(
			principalMiddleware<Env>([
				(c) => (c.req.header("x-user") ? who(c.req.header("x-user") as string) : null),
			]),
		);
		const guard = createMiddleware(async (c, next) => {
			if (c.req.header("x-user") !== "auditor") return c.json({ code: "FORBIDDEN" }, 403);
			await next();
		});
		app.route("/audit", auditRoutes<Env>(log, { guard }));
		handleErrors(app, { logger: pino({ level: "silent" }) });
		return app;
	}

	it("lists the caller's org for holders of the guard, with filters and a cursor", async () => {
		await log.audit({
			orgId: "org-1",
			actor: who("u1"),
			action: "projects.created",
			target: { kind: "project", id: "p1" },
		});
		clock += 1000;
		await log.audit({
			orgId: "org-1",
			actor: who("u1"),
			action: "projects.deleted",
			target: { kind: "project", id: "p1" },
		});
		await log.audit({ orgId: "org-2", actor: null, action: "projects.created" });
		const a = app();
		expect((await a.request("/audit")).status).toBe(401);
		expect((await a.request("/audit", { headers: { "x-user": "u1" } })).status).toBe(403);
		const res = await a.request("/audit?limit=1&action=projects.*", {
			headers: { "x-user": "auditor" },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: { action: string; actor: unknown; target: unknown }[];
			meta: { nextCursor: string | null };
		};
		expect(body.data).toEqual([
			expect.objectContaining({
				action: "projects.deleted",
				actor: { kind: "user", id: "u1" },
				target: { kind: "project", id: "p1" },
			}),
		]);
		const next = await a.request(`/audit?limit=1&cursor=${body.meta.nextCursor}`, {
			headers: { "x-user": "auditor" },
		});
		expect(
			((await next.json()) as { data: { action: string }[] }).data.map((d) => d.action),
		).toEqual(["projects.created"]);
		const bad = await a.request("/audit?cursor=x", { headers: { "x-user": "auditor" } });
		expect(bad.status).toBe(400);
		const actions = await a.request("/audit/actions", { headers: { "x-user": "auditor" } });
		expect(
			((await actions.json()) as { data: { action: string }[] }).data.map((d) => d.action),
		).toContain("billing.invoice_paid");
	});
});
