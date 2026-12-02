import { describe, expect, it } from "vitest";
import { createDeleteGuards, DeleteBlockedError, defineDeleteGuard } from "./index.ts";

interface Ctx {
	executor: { name: string };
	orgId: string;
}

const reviews = defineDeleteGuard<Ctx>(
	"employee",
	async (id, { orgId }) => (id === "e1" && orgId === "o1" ? "performance.submitted_review" : null),
	{ name: "performance.employee_history" },
);
const payroll = defineDeleteGuard<Ctx>(
	"employee",
	(id) => (id === "e1" ? [{ code: "payroll.open_run", message: "In an open payroll run" }] : null),
	{ name: "payroll.open_runs" },
);
const ctx: Ctx = { executor: { name: "tx" }, orgId: "o1" };

describe("delete guards", () => {
	it("collects every guard's reasons in one 409", async () => {
		const guards = createDeleteGuards([reviews, payroll]);
		const error = await guards.assertDeletable("employee", ["e1", "e2"], ctx).catch((e) => e);
		expect(error).toBeInstanceOf(DeleteBlockedError);
		expect(error).toMatchObject({ status: 409, code: "DELETE_BLOCKED" });
		expect(error.details).toEqual({
			resource: "employee",
			refusals: [
				{
					resource: "employee",
					id: "e1",
					guard: "performance.employee_history",
					code: "performance.submitted_review",
					message: null,
				},
				{
					resource: "employee",
					id: "e1",
					guard: "payroll.open_runs",
					code: "payroll.open_run",
					message: "In an open payroll run",
				},
			],
		});
	});

	it("allows a delete no guard refuses, and resources without guards", async () => {
		const guards = createDeleteGuards([reviews]);
		await expect(
			guards.assertDeletable("employee", "e1", { ...ctx, orgId: "o2" }),
		).resolves.toBeUndefined();
		await expect(guards.assertDeletable("project", "p1", ctx)).resolves.toBeUndefined();
		expect(await guards.guardedResources()).toEqual(["employee"]);
	});

	it("passes the caller's context and loads a lazy list once", async () => {
		const seen: unknown[] = [];
		let loads = 0;
		const guards = createDeleteGuards<Ctx>(async () => {
			loads++;
			return [defineDeleteGuard<Ctx>("doc", (_id, c) => void seen.push(c.executor))];
		});
		await guards.deleteRefusals("doc", ["a", "b"], ctx);
		expect(seen).toEqual([ctx.executor, ctx.executor]);
		expect(loads).toBe(1);
	});

	it("refuses duplicate names, and test overrides replace the list", async () => {
		const guards = createDeleteGuards([reviews, reviews]);
		await expect(guards.deleteRefusals("employee", "e1", ctx)).rejects.toThrow(/Duplicate/);
		guards.setDeleteGuardsForTesting([payroll]);
		expect(await guards.deleteRefusals("employee", "e1", ctx)).toHaveLength(1);
	});
});
