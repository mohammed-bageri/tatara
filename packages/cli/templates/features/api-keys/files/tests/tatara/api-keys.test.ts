import { beforeEach, describe, expect, it } from "vitest";
import { api } from "#tests/helpers/api";
import { asUser } from "#tests/helpers/auth";
import { resetDatabase } from "#tests/helpers/db";

interface Created {
	data: { key: string; apiKey: { id: string; start: string } };
}

describe("/api/api-keys", () => {
	beforeEach(async () => {
		await resetDatabase();
	});

	it("lets an admin create a key that acts with its scopes only, until revoked", async () => {
		const admin = await asUser({ systemRoles: ["admin"] });
		const created = await api.post<Created>(
			"/api/api-keys",
			{ name: "ci", scopes: ["api_key:read"] },
			{ headers: admin },
		);
		expect(created.status).toBe(201);
		const { key, apiKey } = created.body.data;
		expect(key.startsWith(`${apiKey.start}_`)).toBe(true);

		const asKey = { "x-api-key": key };
		const listed = await api.get<{ data: { id: string }[] }>("/api/api-keys", { headers: asKey });
		expect(listed.status).toBe(200);
		expect(listed.body.data.map((k) => k.id)).toEqual([apiKey.id]);
		expect(JSON.stringify(listed.body)).not.toContain(key);
		// a key can't make keys, nor reach what its scopes don't name
		expect(
			(await api.post("/api/api-keys", { name: "x", scopes: ["api_key:read"] }, { headers: asKey }))
				.status,
		).toBe(403);
		expect((await api.get("/api/authorization/roles", { headers: asKey })).status).toBe(403);

		expect((await api.delete(`/api/api-keys/${apiKey.id}`, { headers: admin })).status).toBe(200);
		expect((await api.get("/api/api-keys", { headers: asKey })).status).toBe(401);
	});

	it("refuses scopes about access itself and callers without api_key:manage", async () => {
		const admin = await asUser({ systemRoles: ["admin"] });
		const refused = await api.post<{ code: string }>(
			"/api/api-keys",
			{ name: "x", scopes: ["role:update"] },
			{ headers: admin },
		);
		expect(refused.status).toBe(400);
		expect(refused.body.code).toBe("INVALID_SCOPES");
		const member = await asUser();
		expect(
			(
				await api.post(
					"/api/api-keys",
					{ name: "x", scopes: ["api_key:read"] },
					{ headers: member },
				)
			).status,
		).toBe(403);
	});
});
