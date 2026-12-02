import { describe, expect, it } from "vitest";
import { sleep } from "./async.ts";
import { createLock, type LockStore } from "./lock.ts";

function memoryLockStore(): LockStore & {
	keys: () => string[];
	steal: (key: string, value: string) => void;
} {
	const entries = new Map<string, { value: string; expiresAt: number }>();
	const live = (key: string) => {
		const entry = entries.get(key);
		if (entry && entry.expiresAt <= Date.now()) entries.delete(key);
		return entries.get(key);
	};
	return {
		keys: () => [...entries.keys()].filter((k) => live(k)),
		// another process taking the key after this one's lock expired
		steal: (key, value) => entries.set(key, { value, expiresAt: Date.now() + 60_000 }),
		async add(key, value, ttlMs) {
			if (live(key)) return false;
			entries.set(key, { value, expiresAt: Date.now() + ttlMs });
			return true;
		},
		async delIfEquals(key, value) {
			if (live(key)?.value !== value) return false;
			return entries.delete(key);
		},
		async extendIfEquals(key, value, ttlMs) {
			const entry = live(key);
			if (entry?.value !== value) return false;
			entry.expiresAt = Date.now() + ttlMs;
			return true;
		},
	};
}

describe("createLock", () => {
	it("lets one holder in at a time, under the prefix, and releases after", async () => {
		const store = memoryLockStore();
		const locks = createLock(store, { prefix: "lock:" });
		const first = locks.lock("nightly", 60_000, async () => {
			expect(store.keys()).toEqual(["lock:nightly"]);
			await sleep(30);
			return "ran";
		});
		expect(await locks.lock("nightly", 60_000, async () => "second")).toEqual({ acquired: false });
		expect(await first).toEqual({ acquired: true, value: "ran" });
		expect(store.keys()).toEqual([]);
		expect(await locks.lock("nightly", 60_000, async () => "again")).toEqual({
			acquired: true,
			value: "again",
		});
	});

	it("releases when the work throws", async () => {
		const store = memoryLockStore();
		const locks = createLock(store);
		await expect(
			locks.lock("k", 60_000, async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		expect(store.keys()).toEqual([]);
	});

	it("renews while the work runs past the TTL", async () => {
		const locks = createLock(memoryLockStore());
		const slow = locks.lock("long", 60, () => sleep(200).then(() => "done"), { renew: true });
		await sleep(150);
		expect(await locks.lock("long", 60_000, async () => "early")).toEqual({ acquired: false });
		expect(await slow).toEqual({ acquired: true, value: "done" });
	});

	it("aborts the work's signal when a renewal finds the lock taken, and leaves the new holder's lock", async () => {
		const store = memoryLockStore();
		const locks = createLock(store);
		let aborted: unknown;
		const held = locks.lock(
			"job",
			40,
			async (signal) => {
				store.steal("job", "other");
				await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
				aborted = signal.reason;
			},
			{ renew: true },
		);
		await held;
		expect(String(aborted)).toContain('Lost the lock "job"');
		expect(store.keys()).toEqual(["job"]);
	});

	it("refuses a TTL that is not a positive whole number", async () => {
		const locks = createLock(memoryLockStore());
		await expect(locks.lock("k", 0, async () => 1)).rejects.toThrow("positive whole");
	});
});
