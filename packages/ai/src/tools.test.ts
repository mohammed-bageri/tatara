import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAI } from "./client.ts";
import { type GeminiClient, geminiProvider } from "./gemini.ts";
import { type OpenAIClient, openaiProvider } from "./openai.ts";
import { createFakeAI } from "./testing.ts";
import { defineTool } from "./tools.ts";
import type { AIRequest } from "./types.ts";

const weather = defineTool({
	name: "weather",
	description: "Weather in a city",
	parameters: z.object({ city: z.string() }),
	execute: async ({ city }) => ({ city, tempC: city === "Riyadh" ? 41 : 20 }),
});

const toolCall = (city: unknown, id = "c1") => ({
	toolCalls: [{ id, name: "weather", arguments: { city } }],
});
const afterTool = (r: AIRequest) => r.messages?.at(-1)?.role === "tool";

describe("generateText with tools", () => {
	it("sends the tools' JSON Schema and returns the model's calls unexecuted", async () => {
		const execute = vi.fn();
		const { ai, provider } = createFakeAI({ fallback: toolCall("Riyadh") });
		const res = await ai.generateText("hot?", {
			tools: [{ ...weather, execute }],
			toolChoice: "required",
		});
		expect(provider.calls[0]?.tools).toEqual([
			{
				name: "weather",
				description: "Weather in a city",
				parameters: {
					type: "object",
					properties: { city: { type: "string" } },
					required: ["city"],
					additionalProperties: false,
				},
			},
		]);
		expect(provider.calls[0]?.toolChoice).toBe("required");
		expect(res.toolCalls).toEqual([{ id: "c1", name: "weather", arguments: { city: "Riyadh" } }]);
		expect(execute).not.toHaveBeenCalled();
	});

	it("refuses a tool whose schema has no JSON Schema", async () => {
		const { ai } = createFakeAI();
		const tool = defineTool({ name: "t", parameters: { parse: (v: unknown) => v } });
		await expect(ai.generateText("x", { tools: [tool] })).rejects.toThrow(/needs a zod 4 schema/);
	});
});

describe("runTools", () => {
	it("runs the called tool, feeds the result back and returns the answer with summed usage", async () => {
		const { ai, provider } = createFakeAI({
			rules: [{ match: afterTool, reply: (r) => `It is ${r.messages?.at(-1)?.content}` }],
			fallback: toolCall("Riyadh"),
			usage: { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 },
		});
		const res = await ai.runTools("hot in Riyadh?", { tools: [weather], system: "sys" });
		expect(res.text).toBe('It is {"city":"Riyadh","tempC":41}');
		expect(res.steps).toEqual([
			{
				toolCalls: [{ id: "c1", name: "weather", arguments: { city: "Riyadh" } }],
				results: [
					{
						call: { id: "c1", name: "weather", arguments: { city: "Riyadh" } },
						content: '{"city":"Riyadh","tempC":41}',
					},
				],
			},
		]);
		expect(res.messages.map((m) => m.role)).toEqual(["assistant", "tool", "assistant"]);
		expect(res.usage).toEqual({
			promptTokens: 2_000_000,
			completionTokens: 0,
			totalTokens: 2_000_000,
		});
		expect(res.costUsd).toBe(0);
		expect(provider.calls).toHaveLength(2);
		expect(provider.calls[1]).toMatchObject({ system: "sys", prompt: "hot in Riyadh?" });
		// loop options stay out of the provider request
		expect(provider.calls[0]).not.toHaveProperty("maxSteps");
	});

	it("runs a turn's calls in parallel", async () => {
		let running = 0;
		let peak = 0;
		const slow = defineTool({
			name: "weather",
			parameters: z.object({ city: z.string() }),
			execute: async () => {
				running++;
				peak = Math.max(peak, running);
				await new Promise((r) => setTimeout(r, 5));
				running--;
				return "ok";
			},
		});
		const { ai } = createFakeAI({
			rules: [{ match: afterTool, reply: "done" }],
			fallback: {
				toolCalls: [
					{ id: "a", name: "weather", arguments: { city: "A" } },
					{ id: "b", name: "weather", arguments: { city: "B" } },
				],
			},
		});
		const res = await ai.runTools("x", { tools: [slow] });
		expect(peak).toBe(2);
		expect(res.messages.filter((m) => m.role === "tool")).toHaveLength(2);
	});

	it("turns tools off on the last step so the model must answer", async () => {
		const { ai, provider } = createFakeAI({
			rules: [{ match: (r) => r.toolChoice === "none", reply: "giving up" }],
			fallback: toolCall("Riyadh"),
		});
		const res = await ai.runTools("x", { tools: [weather], maxSteps: 3 });
		expect(res.text).toBe("giving up");
		expect(res.steps).toHaveLength(2);
		expect(provider.calls.map((c) => c.toolChoice)).toEqual([undefined, undefined, "none"]);
	});

	it("reports bad arguments, unknown tools, throws and timeouts back to the model", async () => {
		const boom = defineTool({
			name: "boom",
			parameters: z.object({}),
			execute: () => {
				throw new Error("db down");
			},
		});
		let aborted: AbortSignal | undefined;
		const hang = defineTool({
			name: "hang",
			parameters: z.object({}),
			timeoutMs: 10,
			execute: (_args, { signal }) => {
				aborted = signal;
				return new Promise(() => {});
			},
		});
		const { ai } = createFakeAI({
			rules: [{ match: afterTool, reply: "ok" }],
			fallback: {
				toolCalls: [
					{ id: "1", name: "weather", arguments: { city: 7 } },
					{ id: "2", name: "nope" },
					{ id: "3", name: "boom" },
					{ id: "4", name: "hang" },
				],
			},
		});
		const res = await ai.runTools("x", { tools: [weather, boom, hang] });
		const errors = res.steps[0]?.results.map((r) => r.error);
		expect(errors?.[0]).toMatch(/^invalid arguments/);
		expect(errors?.slice(1)).toEqual(['unknown tool "nope"', "db down", "timed out after 10 ms"]);
		expect(JSON.parse(res.steps[0]?.results[2]?.content ?? "")).toEqual({ error: "db down" });
		expect(aborted?.aborted).toBe(true);
	});

	it("stops on the caller's signal", async () => {
		const controller = new AbortController();
		const stop = defineTool({
			name: "weather",
			parameters: z.object({ city: z.string() }),
			execute: () => {
				controller.abort(new Error("gone"));
				return "x";
			},
		});
		const { ai } = createFakeAI({ fallback: toolCall("A") });
		await expect(ai.runTools("x", { tools: [stop], signal: controller.signal })).rejects.toThrow(
			"gone",
		);
	});
});

describe("runTools events", () => {
	const wait = (name: string, ms: number) =>
		defineTool({
			name,
			parameters: z.object({}),
			execute: () => new Promise((ok) => setTimeout(() => ok(name), ms)),
		});
	const both = {
		text: "Looking.",
		toolCalls: ["slow", "quick"].map((name) => ({ id: name, name, arguments: {} })),
	};

	it("reports each step as it happens", async () => {
		const { ai, provider } = createFakeAI({
			rules: [{ match: afterTool, reply: "done" }],
			fallback: both,
		});
		const seen: string[] = [];
		await ai.runTools("go", {
			tools: [wait("slow", 40), wait("quick", 1)],
			onEvent: (e) =>
				seen.push(
					`${e.type}:${e.step}:${e.type === "text" ? e.text : e.type === "tool-start" ? e.call.name : e.result.call.name}`,
				),
		});
		expect(seen).toEqual([
			"text:1:Looking.",
			"tool-start:1:slow",
			"tool-start:1:quick",
			"tool-end:1:quick",
			"tool-end:1:slow",
			"text:2:done",
		]);
		expect(provider.calls[0]).not.toHaveProperty("onEvent");
	});

	it("goes on when a listener throws or rejects", async () => {
		const { ai } = createFakeAI({
			rules: [{ match: afterTool, reply: "done" }],
			fallback: both,
		});
		const tools = [wait("slow", 1), wait("quick", 1)];
		const thrown = await ai.runTools("go", {
			tools,
			onEvent: () => {
				throw new Error("no");
			},
		});
		const rejected = await ai.runTools("go", { tools, onEvent: async () => Promise.reject("no") });
		expect([thrown.text, rejected.text]).toEqual(["done", "done"]);
	});
});

describe("providers: tool requests and replies", () => {
	const history: AIRequest = {
		prompt: "hot?",
		tools: [{ name: "weather", parameters: { type: "object", properties: {} } }],
		messages: [
			{
				role: "assistant",
				content: "",
				toolCalls: [{ id: "c1", name: "weather", arguments: { city: "Riyadh" } }],
			},
			{ role: "tool", toolCallId: "c1", name: "weather", content: '{"tempC":41}' },
		],
	};

	it("openai: sends tools, assistant tool_calls and tool messages; parses tool_calls", async () => {
		const create = vi.fn(async () => ({
			choices: [
				{
					message: {
						content: null,
						tool_calls: [
							{
								id: "c2",
								type: "function",
								function: { name: "weather", arguments: '{"city":"Jeddah"}' },
							},
						],
					},
					finish_reason: "tool_calls",
				},
			],
		}));
		const client = { chat: { completions: { create } } } as unknown as OpenAIClient;
		const res = await openaiProvider({ client }).generate({ ...history, toolChoice: "auto" });
		expect(create.mock.calls[0]).toEqual([
			{
				model: "gpt-4o-mini",
				messages: [
					{ role: "user", content: "hot?" },
					{
						role: "assistant",
						content: null,
						tool_calls: [
							{
								id: "c1",
								type: "function",
								function: { name: "weather", arguments: '{"city":"Riyadh"}' },
							},
						],
					},
					{ role: "tool", tool_call_id: "c1", content: '{"tempC":41}' },
				],
				tools: [
					{
						type: "function",
						function: { name: "weather", parameters: { type: "object", properties: {} } },
					},
				],
				tool_choice: "auto",
			},
		]);
		expect(res.toolCalls).toEqual([{ id: "c2", name: "weather", arguments: { city: "Jeddah" } }]);
	});

	it("openai: refuses tools with a file", async () => {
		const client = { responses: { create: vi.fn() } } as unknown as OpenAIClient;
		await expect(
			openaiProvider({ client }).generate({
				...history,
				file: { data: new Uint8Array([1]), mimeType: "application/pdf" },
			}),
		).rejects.toMatchObject({ code: "AI_ERROR" });
	});

	it("gemini: sends functionDeclarations and functionResponse turns; parses functionCall parts", async () => {
		const content = {
			role: "model",
			parts: [
				{ functionCall: { name: "weather", args: { city: "Jeddah" } }, thoughtSignature: "sig" },
			],
		};
		const generateContent = vi.fn(async () => ({
			candidates: [{ content, finishReason: "STOP" }],
		}));
		const client = {
			models: { generateContent, embedContent: vi.fn() },
		} as unknown as GeminiClient;
		const res = await geminiProvider({ client }).generate({ ...history, toolChoice: "required" });
		expect(generateContent.mock.calls[0]).toEqual([
			{
				model: "gemini-2.5-flash",
				contents: [
					{ role: "user", parts: [{ text: "hot?" }] },
					{
						role: "model",
						parts: [{ functionCall: { id: "c1", name: "weather", args: { city: "Riyadh" } } }],
					},
					{
						role: "user",
						parts: [{ functionResponse: { id: "c1", name: "weather", response: { tempC: 41 } } }],
					},
				],
				config: {
					tools: [
						{
							functionDeclarations: [
								{ name: "weather", parametersJsonSchema: { type: "object", properties: {} } },
							],
						},
					],
					toolConfig: { functionCallingConfig: { mode: "ANY" } },
				},
			},
		]);
		expect(res.toolCalls).toEqual([
			{ id: "gemini-call-0", name: "weather", arguments: { city: "Jeddah" } },
		]);
		expect(res.providerData).toBe(content);
	});

	it("gemini: replays only text, calls and thoughts from caller-supplied providerData", async () => {
		const generateContent = vi
			.fn<GeminiClient["models"]["generateContent"]>()
			.mockResolvedValue({ text: "ok", candidates: [{ finishReason: "STOP" }] });
		const client = { models: { generateContent, embedContent: vi.fn() } } satisfies GeminiClient;
		const ai = createAI({
			providers: { gemini: { client } },
			default: "gemini",
			logger: { warn() {} },
		});
		await ai.generateText("q", {
			messages: [
				{
					role: "assistant",
					content: "",
					providerData: {
						role: "model",
						parts: [
							{ text: "hi", thoughtSignature: "sig" },
							{ fileData: { fileUri: "gs://secret/doc.pdf", mimeType: "application/pdf" } },
							{ inlineData: { data: "AAAA", mimeType: "image/png" } },
						],
					},
				},
			],
		});
		const turns = generateContent.mock.calls[0]?.[0].contents as { parts: unknown[] }[];
		expect(turns[1]).toEqual({ role: "model", parts: [{ text: "hi", thoughtSignature: "sig" }] });
	});

	it("gemini: replays providerData (thought signatures) and drops its own call ids", async () => {
		const content = {
			role: "model",
			parts: [{ functionCall: { name: "weather", args: {} }, thoughtSignature: "sig" }],
		};
		const generateContent = vi
			.fn<GeminiClient["models"]["generateContent"]>()
			.mockResolvedValueOnce({ candidates: [{ content }] })
			.mockResolvedValueOnce({ text: "41C", candidates: [{ finishReason: "STOP" }] });
		const client = { models: { generateContent, embedContent: vi.fn() } } satisfies GeminiClient;
		const ai = createAI({
			providers: { gemini: { client } },
			default: "gemini",
			logger: { warn() {} },
		});
		const tool = defineTool({ name: "weather", parameters: z.object({}), execute: () => 41 });
		const res = await ai.runTools("hot?", { tools: [tool] });
		expect(res.text).toBe("41C");
		const second = generateContent.mock.calls[1]?.[0].contents;
		expect(second).toEqual([
			{ role: "user", parts: [{ text: "hot?" }] },
			content,
			{
				role: "user",
				parts: [{ functionResponse: { name: "weather", response: { result: 41 } } }],
			},
		]);
	});
});
