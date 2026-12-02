import { describe, expect, it, vi } from "vitest";
import { createAI } from "./client.ts";
import { type GeminiClient, geminiProvider } from "./gemini.ts";
import { type OpenAIClient, openaiProvider } from "./openai.ts";

const pdf = Buffer.from("%PDF-1.7 عقد إيجار");
const logger = { warn: vi.fn() };

function geminiClient(
	response: Awaited<ReturnType<GeminiClient["models"]["generateContent"]>> = {},
) {
	return {
		models: {
			generateContent: vi.fn<GeminiClient["models"]["generateContent"]>(async () => ({
				text: "ok",
				usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
				...response,
			})),
			embedContent: vi.fn<GeminiClient["models"]["embedContent"]>(async () => ({
				embeddings: [{ values: [0.1, 0.2] }],
			})),
		},
	} satisfies GeminiClient;
}

function openaiClient(finish = "stop") {
	return {
		chat: {
			completions: {
				create: vi.fn<OpenAIClient["chat"]["completions"]["create"]>(async () => ({
					choices: [{ message: { content: "chat" }, finish_reason: finish }],
					usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
				})),
			},
		},
		responses: {
			create: vi.fn<OpenAIClient["responses"]["create"]>(async () => ({
				output_text: "file",
				usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
			})),
		},
		embeddings: {
			create: vi.fn<OpenAIClient["embeddings"]["create"]>(async () => ({
				data: [{ embedding: [1, 2] }],
			})),
		},
	} satisfies OpenAIClient;
}

describe("geminiProvider", () => {
	it("is configured only with a key or a client", () => {
		expect(geminiProvider({}).configured).toBe(false);
		expect(geminiProvider({ apiKey: "" }).configured).toBe(false);
		expect(geminiProvider({ apiKey: "k" }).configured).toBe(true);
	});

	it("sends a text prompt with JSON mode, system, temperature and max tokens", async () => {
		const client = geminiClient();
		const res = await geminiProvider({ client }).generate({
			prompt: "hi",
			jsonMode: true,
			system: "sys",
			temperature: 0,
			maxTokens: 9,
		});
		expect(client.models.generateContent).toHaveBeenCalledWith({
			model: "gemini-2.5-flash",
			contents: "hi",
			config: {
				responseMimeType: "application/json",
				systemInstruction: "sys",
				temperature: 0,
				maxOutputTokens: 9,
			},
		});
		expect(res).toMatchObject({
			text: "ok",
			model: "gemini-2.5-flash",
			usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
		});
	});

	it("sends a file as inline base64 bytes before the prompt", async () => {
		const client = geminiClient();
		await geminiProvider({ client, model: "gemini-2.5-pro" }).generate({
			prompt: "extract",
			file: { data: pdf, mimeType: "application/pdf" },
		});
		expect(client.models.generateContent).toHaveBeenCalledWith({
			model: "gemini-2.5-pro",
			contents: [
				{ inlineData: { mimeType: "application/pdf", data: pdf.toString("base64") } },
				{ text: "extract" },
			],
		});
	});

	it("sends the thinking budget, a request's over the provider's, 0 included", async () => {
		const client = geminiClient();
		const provider = geminiProvider({ client, thinkingBudget: 512 });
		await provider.generate({ prompt: "a" });
		await provider.generate({ prompt: "b", thinkingBudget: 0 });
		expect(client.models.generateContent).toHaveBeenNthCalledWith(1, {
			model: "gemini-2.5-flash",
			contents: "a",
			config: { thinkingConfig: { thinkingBudget: 512 } },
		});
		expect(client.models.generateContent).toHaveBeenNthCalledWith(2, {
			model: "gemini-2.5-flash",
			contents: "b",
			config: { thinkingConfig: { thinkingBudget: 0 } },
		});
	});

	it("sends no thinkingConfig without a budget", async () => {
		const client = geminiClient();
		await geminiProvider({ client }).generate({ prompt: "a", maxTokens: 600 });
		expect(client.models.generateContent).toHaveBeenCalledWith({
			model: "gemini-2.5-flash",
			contents: "a",
			config: { maxOutputTokens: 600 },
		});
	});

	it("counts thought tokens as completion tokens and bills them at the output price", async () => {
		const client = geminiClient({
			usageMetadata: {
				promptTokenCount: 1_000_000,
				candidatesTokenCount: 1_000_000,
				thoughtsTokenCount: 3_000_000,
				totalTokenCount: 5_000_000,
			},
		});
		const ai = createAI({
			providers: { gemini: { client, thinkingBudget: 1024 } },
			default: "gemini",
			logger,
		});
		const res = await ai.generateText("x", { thinkingBudget: 0 });
		expect(client.models.generateContent).toHaveBeenCalledWith({
			model: "gemini-2.5-flash",
			contents: "x",
			config: { thinkingConfig: { thinkingBudget: 0 } },
		});
		expect(res.usage).toEqual({
			promptTokens: 1_000_000,
			completionTokens: 4_000_000,
			totalTokens: 5_000_000,
			thoughtTokens: 3_000_000,
		});
		// 0.3 input + 4 x 2.5 output (gemini-2.5-flash)
		expect(res.costUsd).toBe(10.3);
	});

	it("throws SAFETY_FILTER for a blocked prompt or a safety stop", async () => {
		await expect(
			geminiProvider({
				client: geminiClient({ promptFeedback: { blockReason: "SAFETY" } }),
			}).generate({ prompt: "x" }),
		).rejects.toMatchObject({ code: "SAFETY_FILTER" });
		await expect(
			geminiProvider({
				client: geminiClient({ candidates: [{ finishReason: "SAFETY" }] }),
			}).generate({
				prompt: "x",
			}),
		).rejects.toMatchObject({ code: "SAFETY_FILTER" });
	});

	it("passes timeout and signal to the SDK and returns the finish reason", async () => {
		const client = geminiClient({ candidates: [{ finishReason: "STOP" }] });
		const signal = new AbortController().signal;
		const res = await geminiProvider({ client }).generate({ prompt: "hi", timeout: 3000, signal });
		expect(client.models.generateContent.mock.calls[0]?.[0].config).toMatchObject({
			abortSignal: signal,
			httpOptions: { timeout: 3000 },
		});
		expect(res.finishReason).toBe("STOP");
	});

	it("throws MAX_TOKENS with the billed usage for a truncated answer", async () => {
		const client = geminiClient({ candidates: [{ finishReason: "MAX_TOKENS" }] });
		await expect(geminiProvider({ client }).generate({ prompt: "x" })).rejects.toMatchObject({
			code: "MAX_TOKENS",
			usage: { promptTokens: 10, completionTokens: 5 },
		});
	});

	it("embeds in batches of 100, in order", async () => {
		const client = geminiClient();
		client.models.embedContent.mockImplementation(async (params) => ({
			embeddings: (params.contents as string[]).map((t) => ({ values: [Number(t)] })),
		}));
		const texts = Array.from({ length: 250 }, (_, i) => String(i));
		const res = await geminiProvider({ client }).embed?.(texts, {});
		expect(client.models.embedContent).toHaveBeenCalledTimes(3);
		expect(res?.embeddings.map((v) => v[0])).toEqual(texts.map(Number));
		expect(res?.usage).toBeUndefined();
	});

	it.each([
		["fewer vectors than texts", { embeddings: [{ values: [1] }] }],
		["an empty vector", { embeddings: [{ values: [1] }, { values: [] }] }],
		["no embeddings", {}],
	])("throws INVALID_RESPONSE for %s", async (_label, response) => {
		const client = geminiClient();
		client.models.embedContent.mockResolvedValueOnce(response);
		await expect(geminiProvider({ client }).embed?.(["a", "b"], {})).rejects.toMatchObject({
			code: "INVALID_RESPONSE",
		});
	});

	it("embeds with the configured dimensions", async () => {
		const client = geminiClient();
		const result = await geminiProvider({ client, embeddingDimensions: 768 }).embed?.(["a"], {});
		expect(result?.embeddings).toEqual([[0.1, 0.2]]);
		expect(client.models.embedContent).toHaveBeenCalledWith({
			model: "gemini-embedding-001",
			contents: ["a"],
			config: { outputDimensionality: 768 },
		});
	});

	it("classifies SDK errors by message through the client", async () => {
		const client = geminiClient();
		client.models.generateContent.mockRejectedValueOnce(
			new Error('got status: 429 Too Many Requests. {"status":"RESOURCE_EXHAUSTED"}'),
		);
		const ai = createAI({
			providers: { gemini: { client } },
			default: "gemini",
			logger,
		});
		await expect(ai.generateText("x")).rejects.toMatchObject({
			code: "QUOTA_EXCEEDED",
			provider: "gemini",
		});
	});
});

describe("openaiProvider", () => {
	it("sends a text prompt through chat completions", async () => {
		const client = openaiClient();
		const res = await openaiProvider({ client }).generate({
			prompt: "hi",
			system: "sys",
			jsonMode: true,
			temperature: 0.5,
			maxTokens: 7,
		});
		expect(client.chat.completions.create).toHaveBeenCalledWith({
			model: "gpt-4o-mini",
			messages: [
				{ role: "system", content: "sys" },
				{ role: "user", content: "hi" },
			],
			temperature: 0.5,
			max_completion_tokens: 7,
			response_format: { type: "json_object" },
		});
		expect(res).toMatchObject({
			text: "chat",
			model: "gpt-4o-mini",
			usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
		});
	});

	it("sends a PDF as an input_file to the Responses API with the file model", async () => {
		const client = openaiClient();
		const res = await openaiProvider({ client }).generate({
			prompt: "extract",
			jsonMode: true,
			system: "sys",
			file: { data: pdf, mimeType: "application/pdf" },
		});
		expect(client.responses.create).toHaveBeenCalledWith({
			model: "gpt-4o",
			instructions: "sys",
			text: { format: { type: "json_object" } },
			input: [
				{
					role: "user",
					content: [
						{
							type: "input_file",
							filename: "document.pdf",
							file_data: `data:application/pdf;base64,${pdf.toString("base64")}`,
						},
						{ type: "input_text", text: "extract" },
					],
				},
			],
		});
		expect(client.chat.completions.create).not.toHaveBeenCalled();
		expect(res).toMatchObject({ text: "file", model: "gpt-4o", usage: { totalTokens: 120 } });
	});

	it("sends an image as an input_image", async () => {
		const client = openaiClient();
		const png = new Uint8Array([137, 80, 78, 71]);
		await openaiProvider({ client }).generate({
			prompt: "what is it",
			file: { data: png, mimeType: "image/png" },
			model: "gpt-4.1",
		});
		expect(client.responses.create).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "gpt-4.1",
				input: [
					{
						role: "user",
						content: [
							{
								type: "input_image",
								image_url: `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
								detail: "auto",
							},
							{ type: "input_text", text: "what is it" },
						],
					},
				],
			}),
		);
	});

	it("throws SAFETY_FILTER on a content_filter stop", async () => {
		await expect(
			openaiProvider({ client: openaiClient("content_filter") }).generate({ prompt: "x" }),
		).rejects.toMatchObject({ code: "SAFETY_FILTER" });
	});

	it("returns the finish reason and passes timeout and signal as request options", async () => {
		const client = openaiClient();
		const signal = new AbortController().signal;
		const res = await openaiProvider({ client }).generate({ prompt: "hi", timeout: 3000, signal });
		expect(client.chat.completions.create.mock.calls[0]?.[1]).toEqual({ signal, timeout: 3000 });
		expect(res.finishReason).toBe("stop");
	});

	it("throws MAX_TOKENS with the billed usage on a length stop", async () => {
		await expect(
			openaiProvider({ client: openaiClient("length") }).generate({ prompt: "x" }),
		).rejects.toMatchObject({ code: "MAX_TOKENS", usage: { totalTokens: 15 } });
	});

	it("throws MAX_TOKENS when the Responses API stops at max_output_tokens", async () => {
		const client = openaiClient();
		client.responses.create.mockResolvedValueOnce({
			output_text: "{",
			status: "incomplete",
			incomplete_details: { reason: "max_output_tokens" },
			usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
		});
		await expect(
			openaiProvider({ client }).generate({
				prompt: "x",
				file: { data: pdf, mimeType: "application/pdf" },
			}),
		).rejects.toMatchObject({ code: "MAX_TOKENS", usage: { totalTokens: 3 } });
	});

	it("reports embedding usage and refuses a short answer", async () => {
		const client = openaiClient();
		client.embeddings.create.mockResolvedValueOnce({
			data: [{ embedding: [1, 2] }],
			usage: { prompt_tokens: 4, total_tokens: 4 },
		});
		expect((await openaiProvider({ client }).embed?.(["a"], {}))?.usage).toEqual({
			promptTokens: 4,
			completionTokens: 0,
			totalTokens: 4,
		});
		await expect(openaiProvider({ client }).embed?.(["a", "b"], {})).rejects.toMatchObject({
			code: "INVALID_RESPONSE",
		});
	});

	it("embeds with dimensions from the call over the config", async () => {
		const client = openaiClient();
		await openaiProvider({ client, embeddingDimensions: 1536 }).embed?.(["a"], { dimensions: 768 });
		expect(client.embeddings.create).toHaveBeenCalledWith({
			model: "text-embedding-3-small",
			input: ["a"],
			dimensions: 768,
		});
	});

	it("falls back from OpenAI billing to Gemini through the client", async () => {
		const oa = openaiClient();
		oa.chat.completions.create.mockRejectedValueOnce(
			Object.assign(new Error("You exceeded your current quota"), {
				status: 429,
				code: "insufficient_quota",
			}),
		);
		const ai = createAI({
			providers: { openai: { client: oa }, gemini: { client: geminiClient() } },
			default: "openai",
			fallback: "gemini",
			logger,
		});
		const res = await ai.generateText("hi");
		expect(res).toMatchObject({ provider: "gemini", text: "ok", model: "gemini-2.5-flash" });
		expect(res.costUsd).toBe(0.000016);
	});
});
