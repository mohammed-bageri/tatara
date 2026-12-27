import { sessionCookie } from "@tatara/auth/testing";
import { connectThroughSignIn } from "@tatara/mcp/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "#apps/api/app";
import { mcpSignInOptions } from "#modules/mcp/services/sign-in";
import { auth } from "#modules/users/services/auth";
import { api } from "#tests/helpers/api";
import { authenticate } from "#tests/helpers/auth";
import { resetDatabase } from "#tests/helpers/db";

const connect = async (user: Awaited<ReturnType<typeof authenticate>>) =>
	connectThroughSignIn({
		fetch: (url, init) => app.request(url, init),
		auth,
		authOptions: mcpSignInOptions,
		cookie: await sessionCookie(auth, user.userId),
		organizationId: user.orgId,
	});
const list = (headers: Record<string, string>) =>
	api.get<{ data: { id: string; clientId: string; clientName: string }[] }>("/api/connections", {
		headers,
	});

describe("AI products", () => {
	beforeEach(async () => {
		await resetDatabase();
	});

	it("connects, answers, and stops at once when disconnected", async () => {
		const user = await authenticate();
		const { client, accessToken, clientId } = await connect(user);
		const answer = await client.callTool({ name: "say_hello", arguments: { name: "Sara" } });
		expect(answer.structuredContent).toEqual({ message: "Hello, Sara!" });

		const headers = { authorization: `Bearer ${accessToken}` };
		expect((await api.get("/api/me", { headers })).status).toBe(401);
		expect((await list(headers)).status).toBe(401);

		const [connection] = (await list(user.headers)).body.data;
		expect(connection).toMatchObject({ clientId, clientName: "Test AI" });
		const other = await authenticate();
		const path = `/api/connections/${connection?.id}`;
		expect((await api.delete(path, { headers: other.headers })).status).toBe(404);
		expect((await api.delete(path, { headers: user.headers })).status).toBe(204);
		await expect(client.callTool({ name: "say_hello", arguments: {} })).rejects.toThrow();
		expect((await list(user.headers)).body.data).toEqual([]);
	});

	it("says where to sign in", async () => {
		const response = await app.request("/mcp", { method: "POST" });
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource");
	});
});
