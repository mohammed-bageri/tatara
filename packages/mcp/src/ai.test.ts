import type { Principal } from "@tatara/auth";
import { expect, it } from "vitest";
import { notes } from "../test/app.ts";
import { toAITools } from "./ai.ts";
import { mcpCommands } from "./commands.ts";
import { createToolRunner, type McpWrite } from "./index.ts";

const sara: Principal = { userId: "sara", orgId: "acme", roles: [], kind: "user", claims: {} };
const viewer = { ...sara, userId: "viewer" };
const log = () => {};
const writes: McpWrite[] = [];
const runner = createToolRunner({
	tools: notes(),
	can: async (p, key) => p.userId === "sara" || key === "note:read",
	onWrite: async (w) => {
		writes.push(w);
	},
	logger: { info: log, warn: log, error: log } as never,
});
const context = { signal: new AbortController().signal } as never;

it("offers only what this person may use", async () => {
	expect((await toAITools(runner, viewer)).map((t) => t.name)).toEqual(["list_notes"]);
});

it("runs through the runner, so it is checked and recorded", async () => {
	const tools = await toAITools(runner, sara);
	const create = tools.find((t) => t.name === "create_note");
	expect(await create?.execute?.({ text: "x" }, context)).toEqual({ id: "n1" });
	expect(writes).toMatchObject([{ tool: "create_note", clientId: null, ok: true }]);
	await expect(create?.execute?.({}, context)).rejects.toThrow(/text/);
});

it("leaves destructive tools out until the app can ask the person", async () => {
	const names = async (o?: Parameters<typeof toAITools>[2]) =>
		(await toAITools(runner, sara, o)).map((t) => t.name);
	expect(await names()).toEqual(["list_notes", "create_note"]);
	const before = writes.length;
	const asked: unknown[] = [];
	const tools = await toAITools(runner, sara, {
		confirm: async (tool, input) => {
			asked.push([tool.name, input]);
			return asked.length > 1;
		},
	});
	const remove = tools.find((t) => t.name === "delete_note");
	await expect(remove?.execute?.({ id: "1" }, context)).rejects.toThrow(/said no/);
	expect(writes).toHaveLength(before);
	expect(await remove?.execute?.({ id: "1" }, context)).toEqual({});
	expect(asked).toEqual([
		["delete_note", { id: "1" }],
		["delete_note", { id: "1" }],
	]);
});

it("lists every tool with its effect and permission", async () => {
	const lines: string[] = [];
	const [command] = mcpCommands({ mcpTools: notes(), print: (line) => lines.push(line) });
	await command?.run({} as never, {} as never);
	expect(command?.name).toBe("mcp:tools");
	expect(lines.join("\n")).toMatch(/create_note\s+write\s+note:create/);
	expect(lines.join("\n")).toMatch(/delete_note\s+destructive\s+note:create/);
});
