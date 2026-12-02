import { beforeEach, describe, expect, it } from "vitest";
import { entitlements } from "#core/entitlements/index";
import { api } from "#tests/helpers/api";
import { authenticate } from "#tests/helpers/auth";
import { resetDatabase } from "#tests/helpers/db";

// without organizations every check runs in the single tenant "default"
const orgOf = (user: { orgId?: string }) => user.orgId ?? "default";

describe("entitlements", () => {
	beforeEach(async () => {
		await resetDatabase();
		await entitlements.invalidateAll();
	});

	it("refuses a feature the org's plan lacks", async () => {
		const user = await authenticate();
		const res = await api.get("/api/premium-greetings", { headers: user.headers });
		expect(res.status).toBe(403);
		expect(res.body).toMatchObject({ code: "ENTITLEMENT_FEATURE_DENIED" });
	});

	it("grants through the org's plan, and an override wins", async () => {
		const user = await authenticate();
		await entitlements.setPlanGrant("pro", { key: "premium_greetings" });
		await entitlements.setOrgPlan(orgOf(user), "pro");
		expect((await api.get("/api/premium-greetings", { headers: user.headers })).status).toBe(200);
		await entitlements.setOverride(orgOf(user), { key: "premium_greetings", enabled: false });
		expect((await api.get("/api/premium-greetings", { headers: user.headers })).status).toBe(403);
	});

	it("reports the caller's org", async () => {
		const user = await authenticate();
		await entitlements.setOverride(orgOf(user), { key: "greetings_per_day", limit: 5 });
		const res = await api.get<{ data: { orgId: string; limits: Record<string, number | null> } }>(
			"/api/entitlements/me",
			{ headers: user.headers },
		);
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ orgId: orgOf(user), limits: { greetings_per_day: 5 } });
	});

	it("stores overrides with their expiry and keeps createdAt on update", async () => {
		const expiresAt = new Date(Date.now() + 60_000);
		const first = await entitlements.setOverride("org-a", { key: "premium_greetings", expiresAt, note: "trial" });
		const again = await entitlements.setOverride("org-a", { key: "premium_greetings", expiresAt });
		const [row] = await entitlements.listOverrides("org-a");
		expect(row).toMatchObject({ key: "premium_greetings", enabled: true, limit: null, note: null });
		expect(row?.expiresAt?.getTime()).toBe(expiresAt.getTime());
		expect(again.createdAt.getTime()).toBe(first.createdAt.getTime());
		expect(await entitlements.hasFeature("org-a", "premium_greetings")).toBe(true);
		expect(await entitlements.removeOverride("org-a", "premium_greetings")).toBe(true);
		expect(await entitlements.removeOverride("org-a", "premium_greetings")).toBe(false);
	});

	it("ignores an expired override", async () => {
		await entitlements.setOverride("org-b", {
			key: "premium_greetings",
			expiresAt: new Date(Date.now() - 1000),
		});
		expect(await entitlements.hasFeature("org-b", "premium_greetings")).toBe(false);
	});

	it("lists plans and moves an org between them", async () => {
		await entitlements.setPlanGrant("pro", { key: "greetings_per_day", limit: 100 });
		await entitlements.setPlanGrant("pro", { key: "premium_greetings" });
		expect(await entitlements.listPlans()).toEqual([
			{
				plan: "pro",
				grants: expect.arrayContaining([
					{ key: "greetings_per_day", enabled: true, limit: 100 },
					{ key: "premium_greetings", enabled: true, limit: null },
				]),
			},
		]);
		await entitlements.setOrgPlan("org-c", "pro");
		expect(await entitlements.limitOf("org-c", "greetings_per_day")).toBe(100);
		await entitlements.setOrgPlan("org-c", null);
		expect(await entitlements.orgPlan("org-c")).toBeNull();
		expect(await entitlements.limitOf("org-c", "greetings_per_day")).toBeNull();
	});
});
