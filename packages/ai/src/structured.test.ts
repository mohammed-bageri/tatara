import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type GeminiClient, geminiProvider } from "./gemini.ts";
import { type OpenAIClient, openaiProvider } from "./openai.ts";
import { geminiSchema, isStrictCompatible, toJsonSchema } from "./schema.ts";
import { createFakeAI } from "./testing.ts";
import type { AIResponseFormat } from "./types.ts";

const Answer = z.object({ answerable: z.boolean(), citations: z.array(z.string()) });
const answerSchema = {
	type: "object",
	properties: {
		answerable: { type: "boolean" },
		citations: { type: "array", items: { type: "string" } },
	},
	required: ["answerable", "citations"],
	additionalProperties: false,
};

describe("generateJson structured output", () => {
	it("sends the zod schema as a strict JSON Schema and validates the reply", async () => {
		const { ai, provider } = createFakeAI({
			fallback: { json: { answerable: true, citations: ["S1"] } },
		});
		const res = await ai.generateJson("q", Answer, { schemaName: "answer" });
		expect(res.data).toEqual({ answerable: true, citations: ["S1"] });
		expect(provider.calls[0]).toMatchObject({
			jsonMode: true,
			responseFormat: { name: "answer", schema: answerSchema, strict: true },
		});
	});

	it("is not strict when a key is optional", async () => {
		const { ai, provider } = createFakeAI({ fallback: { json: { a: "x" } } });
		await ai.generateJson("q", z.object({ a: z.string(), b: z.string().optional() }));
		expect(provider.calls[0]?.responseFormat).toMatchObject({ name: "response", strict: false });
	});

	it("falls back to JSON mode for a schema without JSON Schema, or with structured: false", async () => {
		const { ai, provider } = createFakeAI({ fallback: { json: { n: "2" } } });
		const transformed = z.object({ n: z.string().transform(Number) });
		expect((await ai.generateJson("q", transformed)).data).toEqual({ n: 2 });
		await ai.generateJson("q", Answer.partial(), { structured: false });
		await ai.generateJson("q", { parse: (v: unknown) => v });
		for (const call of provider.calls) {
			expect(call.jsonMode).toBe(true);
			expect(call.responseFormat).toBeUndefined();
		}
	});

	it("still throws INVALID_RESPONSE with usage on a reply that fails the schema", async () => {
		const { ai } = createFakeAI({ fallback: { json: { answerable: "yes" } } });
		await expect(ai.generateJson("q", Answer)).rejects.toMatchObject({
			code: "INVALID_RESPONSE",
			usage: { totalTokens: 30 },
			costUsd: 0,
		});
	});

	it("validates with a Standard Schema that has no parse", async () => {
		const standard = { "~standard": Answer["~standard"] };
		const { ai } = createFakeAI({ fallback: { json: { answerable: false, citations: [] } } });
		expect((await ai.generateJson("q", standard)).data).toEqual({
			answerable: false,
			citations: [],
		});
		const bad = createFakeAI({ fallback: { json: {} } });
		await expect(bad.ai.generateJson("q", standard)).rejects.toMatchObject({
			code: "INVALID_RESPONSE",
		});
	});
});

const format: AIResponseFormat = { name: "answer", schema: answerSchema, strict: true };

describe("providers: response format", () => {
	it("openai chat: json_schema response_format", async () => {
		const create = vi.fn(async (_params: unknown) => ({
			choices: [{ message: { content: "{}" } }],
		}));
		const client = { chat: { completions: { create } } } as unknown as OpenAIClient;
		await openaiProvider({ client }).generate({
			prompt: "q",
			jsonMode: true,
			responseFormat: format,
		});
		expect(create.mock.calls[0]?.[0]).toMatchObject({
			response_format: {
				type: "json_schema",
				json_schema: { name: "answer", schema: answerSchema, strict: true },
			},
		});
	});

	it("openai responses (file): json_schema text format", async () => {
		const create = vi.fn(async (_params: unknown) => ({ output_text: "{}" }));
		const client = { responses: { create } } as unknown as OpenAIClient;
		await openaiProvider({ client }).generate({
			prompt: "q",
			responseFormat: format,
			file: { data: new Uint8Array([1]), mimeType: "application/pdf" },
		});
		expect(create.mock.calls[0]?.[0]).toMatchObject({
			text: { format: { type: "json_schema", name: "answer", schema: answerSchema, strict: true } },
		});
	});

	it("gemini: JSON mime type and responseJsonSchema cut to the keywords it accepts", async () => {
		const generateContent = vi.fn<GeminiClient["models"]["generateContent"]>(async () => ({
			text: "{}",
		}));
		const client = { models: { generateContent, embedContent: vi.fn() } } satisfies GeminiClient;
		const schema = toJsonSchema(
			z.object({
				code: z
					.string()
					.regex(/^[A-Z]+$/)
					.default("A"),
			}),
		);
		await geminiProvider({ client }).generate({
			prompt: "q",
			responseFormat: { name: "r", schema: schema ?? {}, strict: false },
		});
		expect(generateContent.mock.calls[0]?.[0].config).toEqual({
			responseMimeType: "application/json",
			responseJsonSchema: {
				type: "object",
				properties: { code: { type: "string" } },
				required: ["code"],
				additionalProperties: false,
			},
		});
	});
});

describe("schema helpers", () => {
	it("isStrictCompatible checks nested objects", () => {
		expect(isStrictCompatible(answerSchema)).toBe(true);
		expect(
			isStrictCompatible({
				...answerSchema,
				properties: { inner: { type: "object", properties: { a: {} }, required: [] } },
				required: ["inner"],
			}),
		).toBe(false);
	});

	it("geminiSchema keeps property names that look like dropped keywords", () => {
		expect(
			geminiSchema({ type: "object", properties: { pattern: { type: "string", pattern: "x" } } }),
		).toEqual({ type: "object", properties: { pattern: { type: "string" } } });
	});
});
