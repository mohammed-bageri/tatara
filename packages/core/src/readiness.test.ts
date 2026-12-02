import { expect, it, vi } from "vitest";
import { createReadiness } from "./index.ts";

it("is ready when every check passes", async () => {
	const r = createReadiness();
	r.registerReadinessCheck("db", async () => {});
	expect(await r.runReadinessChecks()).toEqual({ ready: true, checks: { db: "ok" } });
});

it("is not ready when a check throws", async () => {
	const r = createReadiness();
	r.registerReadinessCheck("db", async () => {});
	r.registerReadinessCheck("redis", async () => {
		throw new Error("down");
	});
	expect(await r.runReadinessChecks()).toEqual({
		ready: false,
		checks: { db: "ok", redis: "failed" },
	});
});

it("is not ready once shutdown has started, without running the checks", async () => {
	let shuttingDown = false;
	const check = vi.fn(async () => {});
	const r = createReadiness({ isShuttingDown: () => shuttingDown });
	r.registerReadinessCheck("db", check);
	expect((await r.runReadinessChecks()).ready).toBe(true);
	shuttingDown = true;
	expect(await r.runReadinessChecks()).toEqual({ ready: false, checks: {}, shuttingDown: true });
	expect(check).toHaveBeenCalledTimes(1);
});

it("counts a check that hangs past its timeout as not ready", async () => {
	const r = createReadiness({ checkTimeoutMs: 20 });
	r.registerReadinessCheck("db", async () => {});
	r.registerReadinessCheck("redis", () => new Promise(() => {}));
	expect(await r.runReadinessChecks()).toEqual({
		ready: false,
		checks: { db: "ok", redis: "timeout" },
	});
});
