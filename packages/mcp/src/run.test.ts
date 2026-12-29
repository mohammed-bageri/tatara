import type { Principal } from "@tatara/auth";
import { ConflictError } from "@tatara/http";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
	createToolRunner,
	defineMcpTool,
	type McpTool,
	type McpWrite,
	type ToolRunnerOptions,
} from "./index.ts";

const person: Principal = {
	userId: "sara",
	orgId: "acme",
	roles: [],
	kind: "user",
	claims: {},
};
const ctx = { principal: person, clientId: "claude", callId: "call-1" };

let ran: string[];
let repeatKeys: string[];
let writes: McpWrite[];
let logs: string[];
let slowSignal: AbortSignal | undefined;
beforeEach(() => {
	ran = [];
	repeatKeys = [];
	writes = [];
	logs = [];
	slowSignal = undefined;
});

const base = {
	title: "T",
	description: "D",
	input: z.object({}),
	output: z.any(),
	permission: null,
};
const note = defineMcpTool({
	...base,
	name: "create_note",
	input: z.object({ text: z.string().min(1) }),
	output: z.object({ id: z.string() }),
	permission: "note:create",
	effect: "write",
	execute: ({ input, repeatKey }) => {
		ran.push(input.text);
		repeatKeys.push(repeatKey);
		return { id: "n1" };
	},
});
const tools: McpTool[] = [
	note,
	defineMcpTool({
		...base,
		name: "list_notes",
		permission: "note:read",
		effect: "read",
		output: z.array(z.string()),
		execute: () => ["a"],
		text: (list) => `${list.length} note`,
	}),
	defineMcpTool({ ...base, name: "premium", feature: "gold", effect: "read", execute: () => 1 }),
	defineMcpTool({
		...base,
		name: "explodes",
		effect: "read",
		execute: () => {
			throw new Error("password=hunter2");
		},
	}),
	defineMcpTool({
		...base,
		name: "conflict",
		effect: "destructive",
		execute: () => {
			throw new ConflictError("This note is locked");
		},
	}),
	defineMcpTool({ ...base, name: "huge", effect: "read", execute: () => "x".repeat(300_000) }),
	defineMcpTool({
		...base,
		name: "wrong",
		effect: "read",
		output: z.object({ secret: z.number() }),
		execute: () => ({ secret: "hunter2" }) as never,
	}),
	defineMcpTool({
		...base,
		name: "slow",
		effect: "write",
		timeoutMs: 20,
		execute: ({ signal }) => {
			slowSignal = signal;
			return new Promise(() => {});
		},
	}),
];

const log = (o: unknown, m?: string) => {
	const err = (o as { err?: Error }).err;
	logs.push(`${m ?? ""} ${err?.message ?? ""} ${JSON.stringify(o)}`);
};
const logger = { info: log, warn: log, error: log, child: () => logger } as never;
const options = (more: Partial<ToolRunnerOptions> = {}): ToolRunnerOptions => ({
	tools,
	can: async () => true,
	hasFeature: async () => true,
	onWrite: async (w) => {
		writes.push(w);
	},
	logger,
	...more,
});
const runner = (more?: Partial<ToolRunnerOptions>) => createToolRunner(options(more));
const names = async (r: ReturnType<typeof runner>) =>
	(await r.available(person)).map((t) => t.name);

describe("who may run what", () => {
	it("answers a forbidden tool like an unknown one, and runs nothing", async () => {
		const no = runner({ can: async () => false });
		const forbidden = await no.run("create_note", { text: "x" }, ctx);
		const unknown = await no.run("nope", {}, ctx);
		expect(ran).toEqual([]);
		expect(forbidden).toMatchObject({ ok: false, code: "UNKNOWN_TOOL" });
		expect(forbidden).toEqual({
			...unknown,
			text: (unknown as { text: string }).text.replace("nope", "create_note"),
		});
	});

	it("offers only what this person may use", async () => {
		const r = runner({
			can: async (p, key) => p === person && key === "note:read",
			hasFeature: async () => false,
		});
		expect(await names(r)).toEqual(["list_notes", "explodes", "conflict", "huge", "wrong", "slow"]);
	});

	it("refuses a tool the plan does not include", async () => {
		const seen: unknown[] = [];
		const r = runner({
			hasFeature: async (...args) => {
				seen.push(args);
				return false;
			},
		});
		expect(await r.run("premium", {}, ctx)).toMatchObject({ code: "FEATURE_NOT_INCLUDED" });
		expect(seen).toEqual([["acme", "gold"]]);
	});

	it("closes a tool with a feature when nothing can check features", async () => {
		const { hasFeature: _, ...rest } = options();
		expect(await createToolRunner(rest).run("premium", {}, ctx)).toMatchObject({ ok: false });
	});

	it("lets nothing through when the permission check fails", async () => {
		const r = runner({
			can: async () => {
				throw new Error("db down");
			},
		});
		expect(await r.run("create_note", { text: "x" }, ctx)).toMatchObject({
			code: "INTERNAL_ERROR",
		});
		expect(ran).toEqual([]);
	});
});

describe("limits", () => {
	it("counts per person and per organisation", async () => {
		const r = runner({ limits: { perPerson: 1 } });
		expect(await r.run("list_notes", {}, ctx)).toMatchObject({ ok: true });
		expect(await r.run("list_notes", {}, ctx)).toMatchObject({ code: "RATE_LIMITED" });
		const omar = { ...ctx, principal: { ...person, userId: "omar" } };
		expect(await r.run("list_notes", {}, omar)).toMatchObject({ ok: true });

		const org = runner({ limits: { perOrg: 1 } });
		await org.run("list_notes", {}, ctx);
		expect(await org.run("list_notes", {}, omar)).toMatchObject({ code: "RATE_LIMITED" });
	});

	it("goes on, and says so in the log, when the counter is down", async () => {
		const counter = { increment: () => Promise.reject(new Error("redis down")) };
		expect(await runner({ counter }).run("list_notes", {}, ctx)).toMatchObject({ ok: true });
		expect(logs.join()).toContain("redis down");
	});

	it("refuses a huge request and a huge answer", async () => {
		const r = runner({ limits: { inputBytes: 100 } });
		expect(await r.run("create_note", { text: "x".repeat(200) }, ctx)).toMatchObject({
			code: "INPUT_TOO_LARGE",
		});
		expect(await r.run("huge", {}, ctx)).toMatchObject({ code: "OUTPUT_TOO_LARGE" });
		expect(ran).toEqual([]);
	});

	it("aborts a slow tool", async () => {
		expect(await runner().run("slow", {}, ctx)).toMatchObject({ code: "TIMEOUT" });
		expect(slowSignal?.aborted).toBe(true);
	});

	it("stops when the caller gives up", async () => {
		const gone = new AbortController();
		const pending = runner().run("slow", {}, { ...ctx, signal: gone.signal });
		await new Promise((ok) => setTimeout(ok, 1));
		gone.abort();
		expect(await pending).toMatchObject({ code: "CANCELLED" });
		expect(slowSignal?.aborted).toBe(true);
	});
});

describe("answers", () => {
	it("gives data and text", async () => {
		expect(await runner().run("list_notes", {}, ctx)).toEqual({
			ok: true,
			data: ["a"],
			text: "1 note",
		});
		expect(await runner().run("create_note", { text: "x" }, ctx)).toEqual({
			ok: true,
			data: { id: "n1" },
			text: '{"id":"n1"}',
		});
	});

	it("names the wrong field", async () => {
		const r = await runner().run("create_note", {}, ctx);
		expect(r).toMatchObject({ code: "INVALID_INPUT" });
		expect(r.text).toContain("text");
	});

	it("hides unexpected errors and wrong answers, and logs them", async () => {
		for (const name of ["explodes", "wrong"]) {
			const r = await runner().run(name, {}, ctx);
			expect(r).toMatchObject({ ok: false, code: "INTERNAL_ERROR" });
			expect(r.text).not.toMatch(/hunter2|secret/);
			expect(r.text).toContain("call-1");
		}
		expect(logs.join()).toContain("hunter2");
		expect(logs.join()).toContain("secret");
	});

	it("passes on an AppError's own message", async () => {
		expect(await runner().run("conflict", {}, ctx)).toEqual({
			ok: false,
			code: "CONFLICT",
			text: "This note is locked",
		});
	});
});

describe("writes", () => {
	it("records those that ran, worked or not, and never reads", async () => {
		const r = runner();
		await r.run("create_note", { text: "x" }, ctx);
		await r.run("conflict", {}, ctx);
		await r.run("slow", {}, ctx);
		await r.run("list_notes", {}, ctx);
		await r.run("create_note", {}, ctx);
		expect(writes.map((w) => [w.tool, w.ok, w.code])).toEqual([
			["create_note", true, undefined],
			["conflict", false, "CONFLICT"],
			["slow", false, "TIMEOUT"],
		]);
		expect(writes[0]).toMatchObject({
			effect: "write",
			clientId: "claude",
			callId: "call-1",
			principal: { userId: "sara" },
		});
	});

	it("gives a retried write the same repeatKey, and records both", async () => {
		const r = runner();
		await r.run("create_note", { text: "x" }, { ...ctx, callId: "1" });
		await r.run("create_note", { text: "x" }, { ...ctx, callId: "2" });
		expect(new Set(repeatKeys).size).toBe(1);
		expect(writes.map((w) => w.callId)).toEqual(["1", "2"]);
		await r.run("create_note", { text: "y" }, ctx);
		await r.run("create_note", { text: "x" }, { ...ctx, clientId: "other" });
		await r.run("create_note", { text: "x" }, { ...ctx, principal: { ...person, orgId: "beta" } });
		expect(new Set(repeatKeys).size).toBe(4);
	});

	it("still answers when recording fails, and logs the call", async () => {
		const r = runner({ onWrite: () => Promise.reject(new Error("audit down")) });
		expect(await r.run("create_note", { text: "x" }, ctx)).toMatchObject({ ok: true });
		expect(logs.join()).toMatch(/audit down.*call-1/);
	});
});

describe("tool definitions", () => {
	it.each(["Create Note", "a".repeat(65), "1st", ""])("refuses the name %j", (name) => {
		expect(() => runner({ tools: [{ ...note, name } as McpTool] })).toThrow(/name/);
	});
	it("refuses two tools with one name", () => {
		expect(() => runner({ tools: [note, note] })).toThrow(/create_note/);
	});
	it("refuses a tool that leaves its permission out", () => {
		const { permission: _, ...rest } = note;
		expect(() => runner({ tools: [rest as McpTool] })).toThrow(/create_note.*permission/);
	});
});
