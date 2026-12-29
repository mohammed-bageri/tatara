// Calls the real APIs, only for the providers whose TATARA_TEST_<PROVIDER>_API_KEY is set.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createAI } from "./client.ts";
import { defineTool } from "./tools.ts";

const logger = { warn: () => {} };
const keys = {
	gemini: process.env.TATARA_TEST_GEMINI_API_KEY,
	openai: process.env.TATARA_TEST_OPENAI_API_KEY,
};

for (const name of ["gemini", "openai"] as const) {
	describe.skipIf(!keys[name])(`${name} (live)`, () => {
		const ai = createAI({ providers: { [name]: { apiKey: keys[name] } }, default: name, logger });

		it("answers JSON with usage and cost", { timeout: 60_000 }, async () => {
			const res = await ai.generateJson<{ answer: number }>(
				'What is 2 + 2? Reply as JSON: {"answer": <number>}',
			);
			expect(res.data.answer).toBe(4);
			expect(res.usage?.totalTokens).toBeGreaterThan(0);
			expect(res.costUsd).toBeGreaterThan(0);
		});

		it("embeds at the asked dimensions", { timeout: 60_000 }, async () => {
			const res = await ai.embed(["hello", "مرحبا"], { dimensions: 768 });
			expect(res.embeddings.map((v) => v.length)).toEqual([768, 768]);
		});
	});
}

const claudeKey = process.env.TATARA_TEST_CLAUDE_API_KEY;
const newer = [
	["claude", claudeKey, { claude: { apiKey: claudeKey } }],
	[
		"openai",
		keys.openai,
		{ openai: { apiKey: keys.openai, api: "responses", model: "gpt-6.2-sol" } },
	],
] as const;
for (const [name, key, providers] of newer) {
	describe.skipIf(!key)(`${name} with tools (live)`, () => {
		const ai = createAI({
			providers,
			default: name as never,
			logger,
			pricing: { "gpt-6.2-sol": { inputPerMillion: 2, outputPerMillion: 10 } },
		});
		// the second answer needs the first, so the model must continue its own turn twice
		const tools = [
			defineTool({
				name: "find_order",
				description: "The order number of a customer",
				parameters: z.object({ customer: z.string() }),
				execute: () => ({ order: "A-1734" }),
			}),
			defineTool({
				name: "order_status",
				description: "The status of an order, by its number",
				parameters: z.object({ order: z.string() }),
				execute: ({ order }) => ({ status: order === "A-1734" ? "shipped on Tuesday" : "unknown" }),
			}),
		];

		it("finishes a two-step tool loop", { timeout: 90_000 }, async () => {
			const res = await ai.runTools("Where is Sara's order?", { tools });
			expect(res.steps.map((s) => s.toolCalls[0]?.name)).toEqual(["find_order", "order_status"]);
			expect(res.text).toMatch(/Tuesday/);
			expect(res.costUsd).toBeGreaterThan(0);
		});

		it("streams", { timeout: 60_000 }, async () => {
			const stream = ai.stream("Count from 1 to 5, digits only.");
			let text = "";
			for await (const part of stream) text += part;
			expect(text).toMatch(/1.*5/s);
		});

		it("follows a schema", { timeout: 60_000 }, async () => {
			const schema = z.object({ answer: z.number() });
			expect((await ai.generateJson("What is 2 + 2?", schema)).data).toEqual({ answer: 4 });
		});
	});
}
