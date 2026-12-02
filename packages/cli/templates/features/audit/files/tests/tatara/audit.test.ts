import { beforeEach, describe, expect, it } from "vitest";
import { auditLog } from "#core/audit/index";
import { resetDatabase } from "#tests/helpers/db";

const user = { kind: "user", id: "u1" } as const;

describe("audit log", () => {
	beforeEach(async () => {
		await resetDatabase();
	});

	it("stores entries and pages them newest first, in their org", async () => {
		for (const n of [1, 2, 3]) {
			await auditLog.audit({
				orgId: "org-a",
				actor: n === 3 ? null : user,
				action: "example.greeting_sent",
				target: { kind: "greeting", id: `g${n}` },
				summary: { en: `Greeting ${n}`, ar: `تحية ${n}` },
				meta: { n },
			});
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await auditLog.audit({ orgId: "org-b", actor: null, action: "example.greeting_sent" });

		const first = await auditLog.list("org-a", { limit: 2 });
		expect(first.items.map((r) => r.targetId)).toEqual(["g3", "g2"]);
		expect(first.items[0]).toMatchObject({ actorKind: "system", actorId: null, meta: { n: 3 } });
		expect(first.items[1]?.summary).toEqual({ en: "Greeting 2", ar: "تحية 2" });
		const rest = await auditLog.list("org-a", { limit: 2, cursor: first.nextCursor ?? "" });
		expect(rest.items.map((r) => r.targetId)).toEqual(["g1"]);
		expect(rest.nextCursor).toBeNull();
	});

	it("filters by actor, action, target and time", async () => {
		const before = new Date();
		await auditLog.audit({ orgId: "org-a", actor: user, action: "example.greeting_sent", target: { kind: "greeting", id: "g1" } });
		await auditLog.audit({ orgId: "org-a", actor: null, action: "example.greeting_sent", target: { kind: "greeting", id: "g2" } });
		const ids = async (q: Parameters<typeof auditLog.list>[1]) =>
			(await auditLog.list("org-a", q)).items.map((r) => r.targetId).sort();
		expect(await ids({ actorId: "u1" })).toEqual(["g1"]);
		expect(await ids({ actorKind: "system" })).toEqual(["g2"]);
		expect(await ids({ actions: ["example.*"], targetId: "g2" })).toEqual(["g2"]);
		expect(await ids({ actions: ["other.*"] })).toEqual([]);
		expect(await ids({ from: before })).toEqual(["g1", "g2"]);
		expect(await ids({ to: before })).toEqual([]);
	});

	it("drops a repeated dedupe key and purges old entries", async () => {
		const entry = { orgId: "org-a", actor: null, action: "example.greeting_sent", dedupeKey: "event-1" } as const;
		await auditLog.audit(entry);
		await auditLog.audit(entry);
		expect((await auditLog.list("org-a")).items).toHaveLength(1);
		expect(await auditLog.purge({ before: new Date(Date.now() - 60_000) })).toBe(0);
		expect(await auditLog.purge({ before: new Date(Date.now() + 60_000), batchSize: 1 })).toBe(1);
		expect((await auditLog.list("org-a")).items).toEqual([]);
	});
});
