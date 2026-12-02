import { beforeEach, describe, expect, it } from "vitest";
import { entitlements } from "#core/entitlements/index";
import { adminApi } from "#tests/helpers/api";
import { asStaff } from "#tests/helpers/staff";
import { resetDatabase } from "#tests/helpers/db";

describe("admin /api/entitlements", () => {
	beforeEach(async () => {
		await resetDatabase();
		await entitlements.invalidateAll();
	});

	it("is for staff only", async () => {
		expect((await adminApi.get("/api/entitlements/plans")).status).toBe(401);
	});

	it("sets plan grants, an org's plan and overrides", async () => {
		const headers = await asStaff();
		const grant = await adminApi.put("/api/entitlements/plans/pro/grants/premium_greetings", {}, { headers });
		expect(grant.status).toBe(200);
		expect((await adminApi.put("/api/entitlements/orgs/org-1/plan", { plan: "pro" }, { headers })).status).toBe(
			200,
		);
		const override = await adminApi.put(
			"/api/entitlements/orgs/org-1/overrides/greetings_per_day",
			{ limit: 3 },
			{ headers },
		);
		expect(override.status).toBe(200);
		const view = await adminApi.get<{ data: { plan: string; entitlements: { key: string; source: string }[] } }>(
			"/api/entitlements/orgs/org-1",
			{ headers },
		);
		expect(view.body.data.plan).toBe("pro");
		expect(view.body.data.entitlements).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ key: "premium_greetings", source: "plan" }),
				expect.objectContaining({ key: "greetings_per_day", source: "override" }),
			]),
		);
		const unknown = await adminApi.put("/api/entitlements/plans/pro/grants/nope", {}, { headers });
		expect(unknown.status).toBe(400);
	});
});
