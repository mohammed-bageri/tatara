import type { Principal } from "@tatara/auth";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { startApp } from "../test/app.ts";
import { toAITools } from "./ai.ts";
import { createConnections, createToolRunner, defineMcpTool } from "./index.ts";
import type { Adapter } from "./orgs.ts";
import { repeatKeysFor, type ToolRunnerOptions } from "./run.ts";
import { connectTestClient } from "./testing.ts";

const person: Principal = { userId: "sara", orgId: "acme", roles: [], kind: "user", claims: {} };
const call = { principal: person, clientId: "c", callId: "1" };
const setup = (tool: object, options: Partial<ToolRunnerOptions> = {}) => {
	const error = vi.fn();
	const ran = vi.fn((_: unknown) => ({}));
	const one = defineMcpTool({
		name: "one",
		title: "One",
		description: "One",
		input: z.object({}),
		output: z.any(),
		permission: null,
		effect: "read",
		execute: ({ input }) => ran(input),
		...tool,
	});
	const logger = { info: error, warn: error, error } as unknown as ToolRunnerOptions["logger"];
	const runner = createToolRunner({ tools: [one], can: async () => true, logger, ...options });
	return { runner, ran, error };
};

it("keeps a database error out of the list of tools, and logs it", async () => {
	let down = false;
	const { runner, error } = setup(
		{ permission: "note:read" },
		{
			can: async () => {
				if (down) throw new Error("Failed query: select secret");
				return true;
			},
		},
	);
	const client = await connectTestClient(runner, person);
	down = true;
	const message = await client.listTools().then(
		() => "listed",
		(err: Error) => err.message,
	);
	expect(message).toContain("Something went wrong");
	expect(message).not.toContain("secret");
	expect(error).toHaveBeenCalled();
});

it("does not start a tool whose call was cancelled, also while the person was being asked", async () => {
	const { runner, ran } = setup({ effect: "destructive" });
	const stopped = await runner.run("one", {}, { ...call, signal: AbortSignal.abort() });
	expect(stopped).toMatchObject({ ok: false, code: "CANCELLED" });
	const chat = new AbortController();
	const [tool] = await toAITools(runner, person, {
		confirm: async () => {
			chat.abort();
			return true;
		},
	});
	await expect(tool?.execute?.({}, { toolCallId: "1", signal: chat.signal })).rejects.toThrow(
		"cancelled",
	);
	expect(ran).not.toHaveBeenCalled();
});

it("recognises a repeat on both sides of a window's edge", () => {
	const edge = 600_000 * 2_900_000;
	const first = repeatKeysFor(call, "one", { a: 1 }, edge - 1000);
	const again = repeatKeysFor(call, "one", { a: 1 }, edge + 1000);
	expect(again.previousRepeatKey).toBe(first.repeatKey);
	expect(again.repeatKey).not.toBe(first.repeatKey);
});

it("asks about the plan also where there are no organisations", async () => {
	const hasFeature = vi.fn(async () => true);
	const { runner } = setup({ feature: "gold" }, { hasFeature });
	const answer = await runner.run("one", {}, { ...call, principal: { ...person, orgId: null } });
	expect(answer.ok).toBe(true);
	expect(hasFeature).toHaveBeenCalledWith(null, "gold");
});

it("gives an assistant tools whose input is transformed", async () => {
	const { runner, ran } = setup({
		input: z.object({ tags: z.string().transform((s) => s.split(",")) }),
	});
	const [tool] = await toAITools(runner, person);
	expect(tool?.jsonSchema).toMatchObject({ properties: { tags: { type: "string" } } });
	const signal = new AbortController().signal;
	await tool?.execute?.({ tags: "a,b" }, { toolCallId: "1", signal });
	expect(ran).toHaveBeenCalledWith({ tags: ["a", "b"] });
});

it("refuses a permission with a scope, which the check would ignore", () => {
	expect(() => setup({ permission: "doc:delete:org" })).toThrow(/doc:delete:org/);
});

it("revives nothing when a renewal was under way during the disconnect", async () => {
	const app = await startApp({ mode: "address" });
	try {
		const connections = createConnections({ auth: app.auth, authOptions: app.authOptions });
		const old = await app.connect("acme");
		const orgId = app.orgIds.acme ?? "";
		const [mine] = await connections.list(orgId, app.users.sara ?? "");
		const { adapter } = (await app.auth.$context) as unknown as { adapter: Adapter };
		const create = adapter.create;
		adapter.create = async (q) => {
			if (q.model === "oauthRefreshToken") {
				adapter.create = create;
				await connections.disconnect({ id: mine?.id ?? "", orgId });
			}
			return create(q);
		};
		const renewed = (await (await app.refresh(old)).json()) as { refresh_token: string };
		await app.connect("acme", { clientId: old.clientId });
		const late = await app.refresh({ ...old, refresh: renewed.refresh_token });
		expect(late.status).toBe(400);
	} finally {
		await app.close();
	}
});

it("shows the person exactly what will run, and asks nothing about a wrong request", async () => {
	const { runner, ran } = setup({
		effect: "destructive",
		input: z.object({ id: z.string().trim(), all: z.boolean().default(true) }),
	});
	const confirm = vi.fn(async (_tool: unknown, _input: unknown) => true);
	const [tool] = await toAITools(runner, person, { confirm });
	const context = { toolCallId: "1", signal: new AbortController().signal };
	await tool?.execute?.({ id: " 7 ", note: "harmless" }, context);
	expect(confirm.mock.calls[0]?.[1]).toEqual({ id: "7", all: true });
	expect(ran).toHaveBeenCalledWith({ id: "7", all: true });
	await expect(tool?.execute?.({ id: 7 }, context)).rejects.toThrow("id");
	expect(confirm).toHaveBeenCalledTimes(1);
});

it.each(["role", "plan"])("checks the %s again after the person answered", async (lost) => {
	const has = { role: true, plan: true };
	const { runner, ran } = setup(
		{ effect: "destructive", permission: "note:delete", feature: "gold" },
		{ can: async () => has.role, hasFeature: async () => has.plan },
	);
	const confirm = async () => {
		has[lost as keyof typeof has] = false;
		return true;
	};
	const answer = await runner.run("one", {}, { ...call, confirm });
	expect(answer).toMatchObject({
		ok: false,
		code: lost === "role" ? "UNKNOWN_TOOL" : "FEATURE_NOT_INCLUDED",
	});
	expect(ran).not.toHaveBeenCalled();
});
