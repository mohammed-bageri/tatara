import { describe, expect, it, vi } from "vitest";
import { type ClaudeClient, type ClaudeOptions, claudeProvider } from "./claude.ts";
import { createAI } from "./client.ts";
import type { AIStreamChunk } from "./types.ts";

type Message = Awaited<ReturnType<ReturnType<ClaudeClient["messages"]["stream"]>["finalMessage"]>>;
type Params = Parameters<ClaudeClient["messages"]["stream"]>[0];

const toolUse = { type: "tool_use", id: "t1", name: "add", input: { a: 1 } };
const tools = [
	{
		name: "add",
		description: "Adds",
		parameters: { type: "object", properties: { a: { type: "number" } } },
	},
];

function fake(reply: Record<string, unknown> = {}, events: unknown[] = []) {
	const stream = vi.fn((_params: Params, _options?: object) => ({
		async *[Symbol.asyncIterator]() {
			yield* events;
		},
		finalMessage: async () =>
			({
				content: [{ type: "text", text: "ok" }],
				stop_reason: "end_turn",
				usage: {
					input_tokens: 10,
					cache_creation_input_tokens: 20,
					cache_read_input_tokens: 30,
					output_tokens: 5,
					output_tokens_details: { thinking_tokens: 2 },
				},
				...reply,
			}) as Message,
	}));
	const client = { messages: { stream } } as unknown as ClaudeClient;
	const provider = (options: ClaudeOptions = {}) => claudeProvider({ client, ...options });
	return { client, provider, sent: () => stream.mock.calls[0]?.[0] as Params, stream };
}

describe("claudeProvider", () => {
	it("asks the default model at medium effort, with only the settings Claude takes", async () => {
		const f = fake();
		const signal = new AbortController().signal;
		const res = await f.provider().generate({
			prompt: "p",
			system: "s",
			temperature: 0.2,
			thinkingBudget: 5,
			signal,
			timeout: 9,
		});
		expect(f.stream.mock.calls[0]).toEqual([
			{
				model: "claude-opus-5-6",
				max_tokens: 64_000,
				system: "s",
				messages: [{ role: "user", content: [{ type: "text", text: "p" }] }],
				output_config: { effort: "medium" },
			},
			{ signal, timeout: 9 },
		]);
		expect(res).toMatchObject({
			text: "ok",
			model: "claude-opus-5-6",
			finishReason: "end_turn",
			usage: { promptTokens: 60, completionTokens: 5, totalTokens: 65, thoughtTokens: 2 },
		});
	});

	it("takes another model, effort and output limit, and can leave effort out", async () => {
		const f = fake();
		await f
			.provider({ model: "claude-haiku-5-5", effort: "high" })
			.generate({ prompt: "p", maxTokens: 7 });
		expect(f.sent()).toMatchObject({
			model: "claude-haiku-5-5",
			max_tokens: 7,
			output_config: { effort: "high" },
		});
		const g = fake();
		await g.provider({ effort: null }).generate({ prompt: "p" });
		expect(g.sent()).not.toHaveProperty("output_config");
	});

	it("sends tools and returns the model's calls", async () => {
		const f = fake({ content: [toolUse], stop_reason: "tool_use" });
		const res = await f.provider().generate({ prompt: "p", tools, toolChoice: "none" });
		expect(f.sent()).toMatchObject({
			tools: [
				{
					name: "add",
					description: "Adds",
					input_schema: tools[0]?.parameters,
					eager_input_streaming: true,
				},
			],
			tool_choice: { type: "none" },
			cache_control: { type: "ephemeral" },
		});
		expect(res.toolCalls).toEqual([{ id: "t1", name: "add", arguments: { a: 1 } }]);
	});

	it("refuses to force a tool call, before asking", async () => {
		const f = fake();
		await expect(
			f.provider().generate({ prompt: "p", tools, toolChoice: "required" }),
		).rejects.toThrow(/can't be forced/);
		expect(f.stream).not.toHaveBeenCalled();
	});

	it("sends its own turn back unchanged and groups the tool results", async () => {
		const content = [{ type: "thinking", thinking: "", signature: "s" }, toolUse];
		const first = await fake({ content, stop_reason: "tool_use" })
			.provider()
			.generate({ prompt: "p", tools });
		const f = fake();
		await f.provider().generate({
			prompt: "p",
			tools,
			messages: [
				{
					role: "assistant",
					content: "",
					toolCalls: [{ id: "t1", name: "add", arguments: { a: 1 } }],
					providerData: first.providerData,
				},
				{ role: "tool", toolCallId: "t1", name: "add", content: "2" },
				{ role: "tool", toolCallId: "t2", name: "add", content: "3" },
				{ role: "user", content: "and now?" },
			],
		});
		expect(f.sent().messages.slice(1)).toEqual([
			{ role: "assistant", content },
			{
				role: "user",
				content: [
					{ type: "tool_result", tool_use_id: "t1", content: "2" },
					{ type: "tool_result", tool_use_id: "t2", content: "3" },
				],
			},
			{ role: "user", content: [{ type: "text", text: "and now?" }] },
		]);
	});

	it("rebuilds a turn another provider wrote, and never replays blocks the model can't write", async () => {
		const f = fake();
		const call = { id: "t1", name: "add", arguments: { a: 1 } };
		await f.provider().generate({
			prompt: "p",
			messages: [
				{
					role: "assistant",
					content: "Adding.",
					toolCalls: [call],
					providerData: { role: "model", parts: [{ text: "gemini" }] },
				},
				{
					role: "assistant",
					content: "x",
					providerData: {
						claude: [
							{ type: "document", source: {} },
							{ type: "text", text: "x" },
						],
					},
				},
			],
		});
		expect(f.sent().messages.slice(1)).toEqual([
			{ role: "assistant", content: [{ type: "text", text: "Adding." }, toolUse] },
			{ role: "assistant", content: [{ type: "text", text: "x" }] },
		]);
	});

	it("uses the schema when strict, and asks for JSON otherwise", async () => {
		const schema = { type: "object", properties: {}, additionalProperties: false };
		const f = fake();
		await f
			.provider()
			.generate({ prompt: "p", responseFormat: { name: "r", schema, strict: true } });
		expect(f.sent().output_config).toEqual({
			effort: "medium",
			format: { type: "json_schema", schema },
		});
		for (const request of [
			{ responseFormat: { name: "r", schema, strict: false } },
			{ jsonMode: true },
		]) {
			const g = fake();
			await g.provider().generate({ prompt: "p", system: "s", ...request });
			expect(g.sent().system).toBe("s\n\nReply with one JSON value and nothing else.");
			expect(g.sent().output_config).toEqual({ effort: "medium" });
		}
	});

	it("sends PDFs and images before the text, with tools too", async () => {
		const data = Buffer.from("x");
		for (const [mimeType, type] of [
			["application/pdf", "document"],
			["image/png", "image"],
		] as const) {
			const f = fake();
			await f.provider().generate({ prompt: "p", tools, file: { data, mimeType } });
			expect(f.sent().messages[0]?.content).toEqual([
				{
					type,
					source: { type: "base64", media_type: mimeType, data: data.toString("base64") },
				},
				{ type: "text", text: "p" },
			]);
		}
		await expect(
			fake()
				.provider()
				.generate({ prompt: "p", file: { data, mimeType: "text/csv" } }),
		).rejects.toThrow(/text\/csv/);
	});

	it.each([
		["max_tokens", "MAX_TOKENS"],
		["model_context_window_exceeded", "MAX_TOKENS"],
		["refusal", "SAFETY_FILTER"],
		["schema_enforcement_failed", "INVALID_RESPONSE"],
	])("%s becomes %s, with the billed usage and no tool calls", async (stop_reason, code) => {
		await expect(
			fake({ stop_reason, content: [toolUse] })
				.provider()
				.generate({ prompt: "p" }),
		).rejects.toMatchObject({ code, usage: { totalTokens: 65 } });
	});

	it("streams text as it arrives, then finishes with the calls", async () => {
		const delta = (text: string) => ({
			type: "content_block_delta",
			delta: { type: "text_delta", text },
		});
		const thinking = {
			type: "content_block_delta",
			delta: { type: "thinking_delta", thinking: "no" },
		};
		const f = fake(
			{ content: [{ type: "text", text: "Hi you" }, toolUse], stop_reason: "tool_use" },
			[{ type: "message_start" }, thinking, delta("Hi "), delta("you")],
		);
		const chunks: AIStreamChunk[] = [];
		for await (const c of f.provider().stream?.({ prompt: "p", tools }) ?? []) chunks.push(c);
		expect(chunks.map((c) => (c.type === "text" ? c.text : c.type))).toEqual([
			"Hi ",
			"you",
			"finish",
		]);
		expect(chunks.at(-1)).toMatchObject({ toolCalls: [{ id: "t1" }], usage: { totalTokens: 65 } });
	});

	it("explains Claude's errors", () => {
		const { classifyError } = claudeProvider({ apiKey: "k" });
		const err = (status: number, message: string) => Object.assign(new Error(message), { status });
		const code = (e: Error) => classifyError?.(e).code;
		expect(code(err(400, "Your credit balance is too low"))).toBe("BILLING_ERROR");
		expect(code(err(404, "model: claude-x"))).toBe("MODEL_UNAVAILABLE");
		expect(code(err(401, "invalid x-api-key"))).toBe("INVALID_API_KEY");
		expect(code(err(429, "rate limited"))).toBe("QUOTA_EXCEEDED");
		expect(code(err(529, "Overloaded"))).toBe("MODEL_UNAVAILABLE");
	});

	it("is built by name, priced, and off without a key", async () => {
		const f = fake();
		const ai = createAI({
			providers: { claude: { client: f.client } },
			default: "claude",
			logger: { warn: vi.fn() },
		});
		// 60 in at $4 and 5 out at $20 per million
		expect((await ai.generateText("p")).costUsd).toBe(0.00034);
		expect(claudeProvider({ apiKey: "" }).configured).toBe(false);
	});
});
