import { beforeEach, describe, expect, it } from "vitest";
import { api } from "#tests/helpers/api";
import { asUser } from "#tests/helpers/auth";
import { resetDatabase } from "#tests/helpers/db";

describe("/api/audit", () => {
	beforeEach(async () => {
		await resetDatabase();
	});

	it("needs audit_log:read", async () => {
		expect((await api.get("/api/audit")).status).toBe(401);
		expect((await api.get("/api/audit", { headers: await asUser() })).status).toBe(403);
	});

	it("shows an admin the org's authorization changes", async () => {
		const headers = await asUser({ systemRoles: ["admin"] });
		const created = await api.post(
			"/api/authorization/roles",
			{ key: "editor", name: "Editor", grants: [] },
			{ headers },
		);
		expect(created.status).toBe(201);
		const res = await api.get<{ data: { action: string; target: { kind: string } | null }[] }>(
			"/api/audit?action=authz.role_*",
			{ headers },
		);
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual(
			expect.arrayContaining([expect.objectContaining({ action: "authz.role_created", target: expect.objectContaining({ kind: "role" }) })]),
		);
		const actions = await api.get<{ data: { action: string }[] }>("/api/audit/actions", { headers });
		expect(actions.body.data.map((a) => a.action)).toContain("example.greeting_sent");
	});
});
