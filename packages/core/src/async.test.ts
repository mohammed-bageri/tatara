import { describe, expect, it } from "vitest";
import { backoff, mapWithConcurrency, retry, sleep, TimeoutError, withTimeout } from "./async.ts";

describe("mapWithConcurrency", () => {
	it("keeps input order and never runs more than the limit at once", async () => {
		let inFlight = 0;
		let peak = 0;
		const result = await mapWithConcurrency([5, 1, 4, 2, 3], 2, async (n) => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await new Promise((r) => setTimeout(r, n * 3));
			inFlight--;
			return n * 10;
		});
		expect(result).toEqual([50, 10, 40, 20, 30]);
		expect(peak).toBe(2);
	});

	it("handles an empty list and refuses a non-positive limit", async () => {
		expect(await mapWithConcurrency([], 3, async () => 1)).toEqual([]);
		await expect(mapWithConcurrency([1], 0, async () => 1)).rejects.toThrow("positive integer");
	});
});

describe("withTimeout", () => {
	it("settles with the work, or rejects with a TimeoutError once the bound passes", async () => {
		expect(await withTimeout(Promise.resolve(1), 50)).toBe(1);
		expect(await withTimeout(async () => 2, 50)).toBe(2);
		const late = withTimeout(sleep(200), 10);
		await expect(late).rejects.toBeInstanceOf(TimeoutError);
		await expect(late).rejects.toMatchObject({ timeoutMs: 10 });
	});

	it("rejects with the caller's error, and passes the work's own rejection through", async () => {
		await expect(withTimeout(sleep(200), 5, () => new Error("flush"))).rejects.toThrow("flush");
		await expect(withTimeout(Promise.reject(new Error("boom")), 50)).rejects.toThrow("boom");
	});
});

describe("sleep", () => {
	it("rejects with the signal's reason when it aborts first", async () => {
		const controller = new AbortController();
		const waiting = sleep(10_000, controller.signal);
		controller.abort(new Error("stop"));
		await expect(waiting).rejects.toThrow("stop");
		await expect(sleep(1, AbortSignal.abort(new Error("already")))).rejects.toThrow("already");
	});
});

describe("backoff", () => {
	it("grows exponentially up to the cap, without jitter", () => {
		const policy = { baseMs: 100, maxMs: 1000, jitter: 0 };
		expect([1, 2, 3, 4, 5].map((n) => backoff(policy, n))).toEqual([100, 200, 400, 800, 1000]);
		expect(backoff({ baseMs: 10, factor: 3, jitter: 0 }, 3)).toBe(90);
	});

	it("takes up to `jitter` of the delay off, never adding to it", () => {
		const policy = { baseMs: 1000 };
		expect(backoff(policy, 1, () => 0)).toBe(1000);
		expect(backoff(policy, 1, () => 1)).toBe(800);
		expect(backoff({ baseMs: 1000, jitter: 0.5 }, 2, () => 0.5)).toBe(1500);
		for (let i = 0; i < 100; i++) {
			const delay = backoff(policy, 3);
			expect(delay).toBeGreaterThanOrEqual(3200);
			expect(delay).toBeLessThanOrEqual(4000);
		}
	});

	it("uses listed delays as given, repeating the last", () => {
		expect([1, 2, 3, 9].map((n) => backoff([5, 10, 20], n))).toEqual([5, 10, 20, 20]);
		expect(backoff([], 1)).toBe(0);
	});
});

describe("retry", () => {
	it("tries once per listed delay plus once, then rejects with the last error", async () => {
		let calls = 0;
		await expect(
			retry(
				async (attempt) => {
					calls++;
					throw new Error(`try ${attempt}`);
				},
				{ backoff: [0, 0] },
			),
		).rejects.toThrow("try 3");
		expect(calls).toBe(3);
	});

	it("resolves once a try succeeds, and stops at an error retryIf refuses", async () => {
		expect(
			await retry(
				async (attempt) => {
					if (attempt < 3) throw new Error("flaky");
					return attempt;
				},
				{ backoff: { baseMs: 1 }, attempts: 5 },
			),
		).toBe(3);
		let calls = 0;
		await expect(
			retry(
				async () => {
					calls++;
					throw new Error("fatal");
				},
				{ backoff: [0, 0, 0], retryIf: (error) => (error as Error).message !== "fatal" },
			),
		).rejects.toThrow("fatal");
		expect(calls).toBe(1);
	});
});
