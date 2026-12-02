import { afterEach, describe, expect, it, vi } from "vitest";
import { createAI, RETRY_PROFILES } from "./client.ts";
import { AIError, AITimeoutError, isTimeoutError } from "./errors.ts";
import { createFakeAI, fakeProvider } from "./testing.ts";

const logger = { warn: vi.fn() };
const network = () => new Error("fetch failed");

afterEach(() => vi.useRealTimers());

describe("retry profiles", () => {
	it("names the presets", () => {
		expect(RETRY_PROFILES).toEqual({ interactive: [500], batch: [1000, 2000, 4000], none: [] });
	});

	it("interactive retries once after 500 ms", async () => {
		vi.useFakeTimers();
		const provider = fakeProvider({ fallback: { error: network() } });
		const ai = createAI({ providers: { p: provider }, default: "p", logger });
		const call = ai.generateText("x", { retry: "interactive" });
		const failed = expect(call).rejects.toMatchObject({ code: "AI_ERROR" });
		await vi.advanceTimersByTimeAsync(499);
		expect(provider.calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		await failed;
		expect(provider.calls).toHaveLength(2);
	});

	it("takes a profile name for the client and delays per call over it", async () => {
		const provider = fakeProvider({ fallback: { error: network() } });
		const ai = createAI({
			providers: { p: provider },
			default: "p",
			logger,
			retryDelaysMs: "none",
		});
		await expect(ai.generateText("x")).rejects.toBeInstanceOf(AIError);
		expect(provider.calls).toHaveLength(1);
		provider.reset();
		await expect(ai.generateText("x", { retry: [0, 0] })).rejects.toBeInstanceOf(AIError);
		expect(provider.calls).toHaveLength(3);
	});

	it("applies to embed", async () => {
		const provider = fakeProvider();
		const embed = vi.spyOn(provider, "embed").mockRejectedValue(network());
		const ai = createAI({ providers: { p: provider }, default: "p", logger });
		await expect(ai.embed(["a"], { retry: [0] })).rejects.toBeInstanceOf(AIError);
		expect(embed).toHaveBeenCalledTimes(2);
		expect(embed.mock.calls[0]?.[1]).not.toHaveProperty("retry");
	});
});

describe("deadlineMs", () => {
	it("throws AITimeoutError at the deadline; late settles with the billed reply", async () => {
		const { ai } = createFakeAI({ fallback: { text: "slow", delayMs: 50 } });
		const error = await ai.generateText("x", { deadlineMs: 5 }).catch((e: unknown) => e);
		expect(isTimeoutError(error)).toBe(true);
		const timeout = error as AITimeoutError<{
			text: string;
			usage?: unknown;
			costUsd: number | null;
		}>;
		expect(timeout).toMatchObject({
			code: "TIMEOUT",
			statusCode: 504,
			deadlineMs: 5,
			provider: "fake",
		});
		const late = await timeout.late;
		expect(late).toMatchObject({ text: "slow", usage: { totalTokens: 30 }, costUsd: 0 });
	});

	it("covers retries: a retry that would end past the deadline times out", async () => {
		const provider = fakeProvider({ fallback: { error: network() } });
		const ai = createAI({ providers: { p: provider }, default: "p", logger, retryDelaysMs: [50] });
		await expect(ai.generateText("x", { deadlineMs: 10 })).rejects.toBeInstanceOf(AITimeoutError);
	});

	it("answers normally inside the deadline", async () => {
		const { ai } = createFakeAI({ fallback: "fast" });
		expect((await ai.generateText("x", { deadlineMs: 1000 })).text).toBe("fast");
	});

	it("a late failure rejects late without an unhandled rejection", async () => {
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);
		const { ai } = createFakeAI({
			fallback: { error: new AIError("blocked", "SAFETY_FILTER"), delayMs: 20 },
		});
		const error = (await ai
			.generateText("x", { deadlineMs: 1 })
			.catch((e: unknown) => e)) as AITimeoutError;
		await expect(error.late).rejects.toMatchObject({ code: "SAFETY_FILTER" });
		const ignored = await ai.generateText("x", { deadlineMs: 1 }).catch((e: unknown) => e);
		expect(ignored).toBeInstanceOf(AITimeoutError);
		await new Promise((r) => setTimeout(r, 40));
		process.off("unhandledRejection", unhandled);
		expect(unhandled).not.toHaveBeenCalled();
	});

	it("generateJson takes it too", async () => {
		const { ai } = createFakeAI({ fallback: { json: {}, delayMs: 50 } });
		await expect(ai.generateJson("x", undefined, { deadlineMs: 5 })).rejects.toMatchObject({
			code: "TIMEOUT",
		});
	});
});
