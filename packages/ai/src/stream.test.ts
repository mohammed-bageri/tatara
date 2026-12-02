import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createAI } from "./client.ts";
import { AIError } from "./errors.ts";
import { type GeminiClient, geminiProvider } from "./gemini.ts";
import { type OpenAIClient, openaiProvider } from "./openai.ts";
import { sseResponse } from "./stream.ts";
import { createFakeAI, fakeProvider } from "./testing.ts";
import type { AIProvider, AIStreamChunk } from "./types.ts";

const logger = { warn: vi.fn() };
const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000 };

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
	const out: string[] = [];
	for await (const piece of iterable) out.push(piece);
	return out;
}

async function readSSE(response: Response) {
	const text = await response.text();
	return text
		.trim()
		.split("\n\n")
		.map((block) => {
			const [event, data] = block.split("\n");
			return { event: event?.slice(7), data: JSON.parse(data?.slice(6) ?? "null") };
		});
}

describe("ai.stream", () => {
	it("yields text deltas and settles result with usage, cost and finishReason", async () => {
		const { ai } = createFakeAI({ fallback: "one two three", usage });
		const stream = ai.stream("hi");
		expect(await collect(stream)).toEqual(["one ", "two ", "three"]);
		await expect(stream.result).resolves.toMatchObject({
			text: "one two three",
			provider: "fake",
			model: "fake",
			usage,
			costUsd: 0,
			finishReason: "stop",
		});
	});

	it("settles result without iterating (drains the stream)", async () => {
		const { ai } = createFakeAI({ fallback: "a b" });
		const stream = ai.stream("hi");
		await expect(stream.result).resolves.toMatchObject({ text: "a b" });
		expect(() => stream[Symbol.asyncIterator]()).toThrow(/read once/);
	});

	it("streams a provider without `stream` as one generate chunk", async () => {
		const provider: AIProvider = {
			configured: true,
			generate: async () => ({ text: "whole", model: "m", raw: {} }),
		};
		const ai = createAI({ providers: { p: provider }, default: "p", logger });
		const stream = ai.stream("hi");
		expect(await collect(stream)).toEqual(["whole"]);
		expect((await stream.result).text).toBe("whole");
	});

	it("retries a network error and falls back on exhaustion before the first delta", async () => {
		const flaky = fakeProvider({
			rules: [{ match: "hi", reply: { error: new Error("fetch failed") }, times: 1 }],
			fallback: { error: new AIError("quota", "QUOTA_EXCEEDED") },
		});
		const backup = fakeProvider({ fallback: "from backup" });
		const ai = createAI({
			providers: { a: flaky, b: backup },
			default: "a",
			fallback: "b",
			logger,
			retryDelaysMs: [0],
		});
		const stream = ai.stream("hi");
		expect((await collect(stream)).join("")).toBe("from backup");
		expect((await stream.result).provider).toBe("b");
		expect(flaky.calls).toHaveLength(2);
	});

	it("classifies an error after the first delta and rejects result", async () => {
		const provider: AIProvider = {
			configured: true,
			generate: async () => ({ text: "", model: "m", raw: {} }),
			async *stream(): AsyncIterable<AIStreamChunk> {
				yield { type: "text", text: "partial" };
				throw Object.assign(new Error("rate limit"), { status: 429 });
			},
		};
		const ai = createAI({ providers: { p: provider }, default: "p", logger });
		const stream = ai.stream("hi");
		const seen: string[] = [];
		await expect(
			(async () => {
				for await (const piece of stream) seen.push(piece);
			})(),
		).rejects.toMatchObject({ code: "QUOTA_EXCEEDED", provider: "p" });
		expect(seen).toEqual(["partial"]);
		await expect(stream.result).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
	});

	it("stops on the caller's signal mid-stream with its reason", async () => {
		const { ai, provider } = createFakeAI({ fallback: "a b c d e f" });
		const controller = new AbortController();
		const stream = ai.stream("hi", { signal: controller.signal });
		const seen: string[] = [];
		const reason = new Error("user left");
		await expect(
			(async () => {
				for await (const piece of stream) {
					seen.push(piece);
					if (seen.length === 2) controller.abort(reason);
				}
			})(),
		).rejects.toBe(reason);
		expect(seen).toEqual(["a ", "b "]);
		expect(provider.calls[0]?.signal?.aborted).toBe(true);
	});

	it("aborts the provider's request when the consumer breaks early", async () => {
		const { ai, provider } = createFakeAI({ fallback: "a b c" });
		const stream = ai.stream("hi");
		for await (const _ of stream) break;
		expect(provider.calls[0]?.signal?.aborted).toBe(true);
		await expect(stream.result).rejects.toThrow(/closed before it finished/);
	});

	it("abort() cancels it", async () => {
		const { ai } = createFakeAI({ fallback: "a b c" });
		const stream = ai.stream("hi");
		const seen: string[] = [];
		await expect(
			(async () => {
				for await (const piece of stream) {
					seen.push(piece);
					stream.abort(new Error("stop"));
				}
			})(),
		).rejects.toThrow("stop");
		expect(seen).toEqual(["a "]);
	});
});

describe("openaiProvider stream", () => {
	function streamingClient(chunks: unknown[]) {
		const create = vi.fn(async (params: { stream?: boolean }) => {
			if (!params.stream) throw new Error("expected a stream");
			return (async function* () {
				yield* chunks;
			})();
		});
		return {
			client: {
				chat: { completions: { create } },
				responses: { create: vi.fn() },
				embeddings: { create: vi.fn() },
			} as unknown as OpenAIClient,
			create,
		};
	}

	it("streams deltas, asks for usage, and assembles tool calls", async () => {
		const { client, create } = streamingClient([
			{ choices: [{ delta: { content: "Hel" } }] },
			{ choices: [{ delta: { content: "lo" } }] },
			{
				choices: [
					{
						delta: {
							tool_calls: [{ index: 0, id: "c1", function: { name: "look", arguments: '{"q":' } }],
						},
					},
				],
			},
			{ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] },
			{ choices: [{ delta: {}, finish_reason: "tool_calls" }] },
			{ choices: [], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } },
		]);
		const chunks: AIStreamChunk[] = [];
		for await (const c of openaiProvider({ client }).stream?.({ prompt: "hi" }) ?? [])
			chunks.push(c);
		expect(create.mock.calls[0]?.[0]).toMatchObject({
			stream: true,
			stream_options: { include_usage: true },
			messages: [{ role: "user", content: "hi" }],
		});
		expect(chunks).toEqual([
			{ type: "text", text: "Hel" },
			{ type: "text", text: "lo" },
			{
				type: "finish",
				model: "gpt-4o-mini",
				usage: { promptTokens: 3, completionTokens: 4, totalTokens: 7 },
				finishReason: "tool_calls",
				toolCalls: [{ id: "c1", name: "look", arguments: { q: "x" } }],
				raw: undefined,
			},
		]);
	});

	it("throws MAX_TOKENS with usage when the stream is cut off", async () => {
		const { client } = streamingClient([
			{ choices: [{ delta: { content: "a" }, finish_reason: "length" }] },
			{ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } },
		]);
		const ai = createAI({ providers: { openai: { client } }, default: "openai", logger });
		await expect(collect(ai.stream("hi"))).rejects.toMatchObject({
			code: "MAX_TOKENS",
			usage: { totalTokens: 3 },
		});
	});
});

describe("geminiProvider stream", () => {
	it("streams parts, skips thoughts, and reports usage from the last chunk", async () => {
		const generateContentStream = vi.fn(async () =>
			(async function* () {
				yield { candidates: [{ content: { parts: [{ text: "thinking", thought: true }] } }] };
				yield { candidates: [{ content: { parts: [{ text: "مرحبا " }] } }] };
				yield {
					candidates: [{ content: { parts: [{ text: "بك" }] }, finishReason: "STOP" }],
					usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
				};
			})(),
		);
		const client = {
			models: { generateContent: vi.fn(), embedContent: vi.fn(), generateContentStream },
		} as unknown as GeminiClient;
		const ai = createAI({ providers: { gemini: { client } }, default: "gemini", logger });
		const stream = ai.stream("hi", { system: "sys" });
		expect(await collect(stream)).toEqual(["مرحبا ", "بك"]);
		expect(await stream.result).toMatchObject({
			text: "مرحبا بك",
			finishReason: "STOP",
			usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
		});
		expect(generateContentStream).toHaveBeenCalledWith(
			expect.objectContaining({ model: "gemini-2.5-flash", contents: "hi" }),
		);
	});

	it("throws SAFETY_FILTER on a safety stop", async () => {
		const client = {
			models: {
				generateContent: vi.fn(),
				embedContent: vi.fn(),
				generateContentStream: async () =>
					(async function* () {
						yield { candidates: [{ finishReason: "SAFETY" }] };
					})(),
			},
		} as unknown as GeminiClient;
		const chunks = geminiProvider({ client }).stream?.({ prompt: "x" }) ?? [];
		await expect(
			(async () => {
				for await (const _ of chunks);
			})(),
		).rejects.toMatchObject({ code: "SAFETY_FILTER" });
	});

	it("falls back to generateContent on a client without generateContentStream", async () => {
		const client = {
			models: {
				generateContent: vi.fn(async () => ({ text: "whole" })),
				embedContent: vi.fn(),
			},
		} satisfies GeminiClient;
		const ai = createAI({ providers: { gemini: { client } }, default: "gemini", logger });
		expect(await collect(ai.stream("hi"))).toEqual(["whole"]);
	});
});

describe("sseResponse", () => {
	it("sends delta events then done with usage and cost, after onDone", async () => {
		const { ai } = createFakeAI({ fallback: "hi there" });
		const onDone = vi.fn();
		const response = sseResponse(ai.stream("x"), { onDone });
		expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
		const events = await readSSE(response);
		expect(events).toEqual([
			{ event: "delta", data: { text: "hi " } },
			{ event: "delta", data: { text: "there" } },
			{
				event: "done",
				data: {
					text: "hi there",
					provider: "fake",
					model: "fake",
					usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
					costUsd: 0,
					finishReason: "stop",
				},
			},
		]);
		expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ text: "hi there" }));
	});

	it("sends an error event with the AIError code and message, and hides any other error", async () => {
		const quota = createFakeAI({ fallback: { error: new AIError("Quota hit", "QUOTA_EXCEEDED") } });
		expect(await readSSE(sseResponse(quota.ai.stream("x")))).toEqual([
			{ event: "error", data: { code: "QUOTA_EXCEEDED", message: "Quota hit" } },
		]);
		const slow = createFakeAI({ fallback: { text: "late", delayMs: 1000 } });
		const controller = new AbortController();
		const onError = vi.fn();
		const response = sseResponse(slow.ai.stream("x"), { signal: controller.signal, onError });
		controller.abort(new Error("internal detail"));
		expect(await readSSE(response)).toEqual([
			{ event: "error", data: { code: "AI_ERROR", message: "AI generation failed" } },
		]);
		expect(onError).toHaveBeenCalledWith(new Error("internal detail"));
	});

	it("hides the provider's own text behind AI_ERROR", async () => {
		const failing = createFakeAI({
			fallback: {
				error: new AIError("AI generation failed: upstream 10.0.0.5 said no", "AI_ERROR"),
			},
		});
		expect(await readSSE(sseResponse(failing.ai.stream("x")))).toEqual([
			{ event: "error", data: { code: "AI_ERROR", message: "AI generation failed" } },
		]);
	});

	it("cancels the model call when the client disconnects", async () => {
		const { ai, provider } = createFakeAI({ fallback: "a b c d" });
		const response = sseResponse(ai.stream("x"));
		const reader = response.body?.getReader();
		await reader?.read();
		await reader?.cancel();
		expect(provider.calls[0]?.signal?.aborted).toBe(true);
	});

	it("works as a Hono handler and aborts on the request's signal", async () => {
		const { ai } = createFakeAI({ fallback: "from hono" });
		const app = new Hono();
		app.post("/chat", (c) =>
			sseResponse(ai.stream("x", { signal: c.req.raw.signal }), { signal: c.req.raw.signal }),
		);
		const res = await app.request("/chat", { method: "POST" });
		expect(res.status).toBe(200);
		const events = await readSSE(res);
		expect(events.map((e) => e.event)).toEqual(["delta", "delta", "done"]);
	});
});
