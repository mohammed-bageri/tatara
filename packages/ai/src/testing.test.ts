import { describe, expect, it } from "vitest";
import { createAI } from "./client.ts";
import { AIError, EmbeddingDimensionError } from "./errors.ts";
import { createFakeAI, fakeProvider, hashEmbedding } from "./testing.ts";
import type { AIProvider } from "./types.ts";
import { cosineSimilarity } from "./vector.ts";

describe("fakeProvider", () => {
	it("answers the first matching rule: substring, pattern or predicate; else the fallback", async () => {
		const { ai } = createFakeAI({
			rules: [
				{ match: "<task kind=", reply: { json: { body: "draft" } } },
				{
					match: /<source key="(S\d)"/,
					reply: (r) => `cites ${/key="(S\d)"/.exec(r.prompt)?.[1]}`,
				},
				{ match: (r) => r.system === "strict", reply: "strict" },
			],
			fallback: { json: { answerable: false } },
		});
		expect((await ai.generateText('<task kind="draft:report"/>')).text).toBe('{"body":"draft"}');
		expect((await ai.generateText('<source key="S2">x</source>')).text).toBe("cites S2");
		expect((await ai.generateText("q", { system: "strict" })).text).toBe("strict");
		expect((await ai.generateText("q")).text).toBe('{"answerable":false}');
	});

	it("limits a rule with times, records calls and resets", async () => {
		const provider = fakeProvider({ rules: [{ match: "x", reply: "once", times: 1 }] });
		const ai = createAI({ providers: { f: provider }, default: "f", logger: { warn() {} } });
		expect((await ai.generateText("x")).text).toBe("once");
		expect((await ai.generateText("x")).text).toBe("fake reply");
		expect(provider.calls.map((c) => c.prompt)).toEqual(["x", "x"]);
		provider.reset();
		expect(provider.calls).toEqual([]);
		expect((await ai.generateText("x")).text).toBe("once");
	});

	it("throws a reply's error, so fallback and error paths can be tested", async () => {
		const down = fakeProvider({ fallback: { error: new AIError("quota", "QUOTA_EXCEEDED") } });
		const up = fakeProvider({ fallback: "backup" });
		const ai = createAI({
			providers: { a: down, b: up },
			default: "a",
			fallback: "b",
			logger: { warn() {} },
		});
		expect(await ai.generateText("x")).toMatchObject({ text: "backup", provider: "b" });
	});

	it("streams in chunks of wordsPerChunk", async () => {
		const { ai } = createFakeAI({ fallback: "a b c d e", wordsPerChunk: 2 });
		const pieces: string[] = [];
		for await (const p of ai.stream("x")) pieces.push(p);
		expect(pieces).toEqual(["a b ", "c d ", "e"]);
	});

	it("embeds deterministically, honours dimensions, and similar texts score higher", async () => {
		const { ai, provider } = createFakeAI();
		const { embeddings } = await ai.embed(["موعد التسليم الخميس", "موعد التسليم", "pizza"]);
		const [a, b, c] = embeddings as [number[], number[], number[]];
		expect(a).toHaveLength(256);
		expect(a).toEqual(hashEmbedding("موعد التسليم الخميس"));
		expect(cosineSimilarity(a, b)).toBeGreaterThan(cosineSimilarity(a, c));
		expect(provider.embedded).toHaveLength(3);
		expect((await ai.embed(["x"], { dimensions: 768 })).embeddings[0]).toHaveLength(768);
		expect(createFakeAI({ embeddingDimensions: 64 }).provider.embeddingDimensions).toBe(64);
	});
});

describe("embedding dimensions", () => {
	const wrongLength = (vector: number[], dims?: number): AIProvider => ({
		configured: true,
		embeddingModel: "m",
		...(dims === undefined ? {} : { embeddingDimensions: dims }),
		generate: async () => ({ text: "", model: "m", raw: {} }),
		embed: async (texts) => ({
			embeddings: texts.map(() => vector),
			usage: { promptTokens: 4, completionTokens: 0, totalTokens: 4 },
		}),
	});

	it("throws EmbeddingDimensionError (with usage) when a vector is not the asked length", async () => {
		const ai = createAI({
			providers: { p: wrongLength([1, 2, 3]) },
			default: "p",
			logger: { warn() {} },
		});
		const error = await ai.embed(["x"], { dimensions: 768 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EmbeddingDimensionError);
		expect(error).toMatchObject({
			code: "DIMENSION_MISMATCH",
			expected: 768,
			actual: 3,
			provider: "p",
			usage: { totalTokens: 4 },
		});
	});

	it("checks the provider's embeddingDimensions when the call sets none", async () => {
		const ai = createAI({
			providers: { p: wrongLength([1, 2], 4) },
			default: "p",
			logger: { warn() {} },
		});
		await expect(ai.embed(["x"])).rejects.toMatchObject({ expected: 4, actual: 2 });
	});

	it("passes vectors of any length when nothing says what to expect", async () => {
		const ai = createAI({
			providers: { p: wrongLength([1, 2]) },
			default: "p",
			logger: { warn() {} },
		});
		expect((await ai.embed(["x"])).embeddings).toEqual([[1, 2]]);
	});

	it("cosineSimilarity refuses vectors of different lengths", () => {
		expect(() => cosineSimilarity([1, 0], [1, 0, 0])).toThrow(EmbeddingDimensionError);
	});
});
