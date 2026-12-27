import type { Principal } from "@tatara/auth";
import { expect, it } from "vitest";
import { z } from "zod";
import { notes, startApp } from "../test/app.ts";
import { createToolRunner, defineMcpTool } from "./index.ts";
import { connectTestClient } from "./testing.ts";

const person: Principal = { userId: "sara", orgId: "acme", roles: [], kind: "user", claims: {} };
const log = () => {};
const logger = { info: log, warn: log, error: log } as never;
const client = (may: string[], extra: ReturnType<typeof notes> = []) =>
	connectTestClient(
		createToolRunner({
			tools: [...notes(), ...extra],
			can: async (_, key) => may.includes(key),
			logger,
		}),
		person,
	);

it("lists only what this person may use", async () => {
	const { tools } = await (await client(["note:read"])).listTools();
	expect(tools.map((t) => t.name)).toEqual(["list_notes"]);
});

it("marks reads, writes and destructive tools", async () => {
	const { tools } = await (await client(["note:read", "note:create"])).listTools();
	expect(tools.map((t) => t.annotations)).toEqual([
		expect.objectContaining({ readOnlyHint: true }),
		expect.objectContaining({ readOnlyHint: false, destructiveHint: false }),
		expect.objectContaining({ readOnlyHint: false, destructiveHint: true }),
	]);
	expect(tools[1]).toMatchObject({
		title: "Create a note",
		inputSchema: { type: "object", required: ["text"] },
		outputSchema: { type: "object", required: ["id"] },
	});
});

it("answers with text and data, and wraps an answer that is not an object", async () => {
	const c = await client(["note:read", "note:create"]);
	expect(await c.callTool({ name: "create_note", arguments: { text: "x" } })).toMatchObject({
		content: [{ type: "text", text: '{"id":"n1"}' }],
		structuredContent: { id: "n1" },
	});
	expect(await c.callTool({ name: "list_notes" })).toMatchObject({
		content: [{ type: "text", text: "[]" }],
		structuredContent: { result: [] },
	});
});

it("sends plain JSON, so a date matches what the tool announces", async () => {
	const day = defineMcpTool({
		name: "day",
		title: "Day",
		description: "Day",
		input: z.object({}),
		output: z.object({ at: z.date(), note: z.string().optional() }),
		permission: null,
		effect: "read",
		execute: () => ({ at: new Date(0) }),
	});
	const c = await client([], [day]);
	await c.listTools();
	expect((await c.callTool({ name: "day" })).structuredContent).toEqual({
		at: "1970-01-01T00:00:00.000Z",
	});
});

it("reports progress only to a caller that asked", async () => {
	const c = await client(["note:create"]);
	const seen: unknown[] = [];
	await c.callTool(
		{ name: "create_note", arguments: { text: "x" } },
		{ onprogress: (p) => seen.push(p.message) },
	);
	expect(seen).toEqual(["Saving"]);
	await c.callTool({ name: "create_note", arguments: { text: "x" } });
	expect(seen).toHaveLength(1);
});

it("gives a failure as an answer the model can read", async () => {
	const c = await client(["note:read"]);
	expect(await c.callTool({ name: "create_note", arguments: { text: "x" } })).toMatchObject({
		isError: true,
		content: [{ text: expect.stringContaining("no tool called") }],
	});
});

it.each(["pick", "address"] as const)(
	"%s: registers the address again when it is missing or its permissions changed",
	async (mode) => {
		const app = await startApp({ mode });
		const slug = mode === "address" ? "acme" : undefined;
		try {
			await app.connect(slug);
			const address = `${app.url}${slug ? `/c/${slug}` : ""}/mcp`;
			const rows = () =>
				(app.db.oauthResource as { identifier: string; allowedScopes: string[] }[]).filter(
					(r) => r.identifier === address,
				);
			// as after a release that added a permission
			for (const row of rows()) row.allowedScopes = ["offline_access", "note:read"];
			expect((await app.connect(slug)).token).toBeTruthy();
			expect(rows()[0]?.allowedScopes).toContain("note:create");
			const at = app.db.oauthResource?.findIndex((r) => r.identifier === address) ?? -1;
			app.db.oauthResource?.splice(at, 1);
			expect((await app.connect(slug)).token).toBeTruthy();
			expect(rows()).toHaveLength(1);
		} finally {
			await app.close();
		}
	},
);
