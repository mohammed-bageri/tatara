import { afterEach, describe, expect, it, vi } from "vitest";
import { type CoreLogger, createLifecycle } from "./index.ts";

const silent = { info: () => {}, error: vi.fn(), child: () => silent } as unknown as CoreLogger;

afterEach(() => {
	vi.useRealTimers();
});

describe("lifecycle", () => {
	it("runs hooks in reverse order", async () => {
		const order: string[] = [];
		const life = createLifecycle({ exit: () => {} });
		life.onShutdown("first", () => {
			order.push("first");
		});
		life.onShutdown("second", () => {
			order.push("second");
		});
		await life.shutdown(0, silent);
		expect(order).toEqual(["second", "first"]);
	});

	it("logs a failing hook and runs the rest", async () => {
		const ran: string[] = [];
		const logger = { ...silent, error: vi.fn() } as unknown as CoreLogger & {
			error: ReturnType<typeof vi.fn>;
		};
		const life = createLifecycle({ exit: () => {} });
		life.onShutdown("ok", () => {
			ran.push("ok");
		});
		life.onShutdown("bad", () => {
			throw new Error("boom");
		});
		await life.shutdown(0, logger);
		expect(ran).toEqual(["ok"]);
		expect(logger.error).toHaveBeenCalledTimes(1);
	});

	it("waits for waitUntil work before the hooks", async () => {
		const order: string[] = [];
		const life = createLifecycle({ exit: () => {} });
		life.waitUntil(
			new Promise<void>((r) =>
				setTimeout(() => {
					order.push("work");
					r();
				}, 20),
			),
		);
		life.onShutdown("hook", () => {
			order.push("hook");
		});
		await life.shutdown(0, silent);
		expect(order).toEqual(["work", "hook"]);
	});

	it("stops waiting after the timeout", async () => {
		vi.useFakeTimers();
		const logger = { ...silent, info: vi.fn() } as unknown as CoreLogger & {
			info: ReturnType<typeof vi.fn>;
		};
		const ran: string[] = [];
		const life = createLifecycle({ exit: () => {}, shutdownTimeoutMs: 1000 });
		life.waitUntil(new Promise(() => {}));
		life.onShutdown("hook", () => {
			ran.push("hook");
		});
		const done = life.shutdown(0, logger);
		await vi.advanceTimersByTimeAsync(1000);
		await done;
		expect(ran).toEqual(["hook"]);
		expect(JSON.stringify(logger.info.mock.calls)).toContain("gave up");
	});

	it("exits 1 when a hook failed, even for a signal's clean shutdown", async () => {
		const exit = vi.fn();
		const life = createLifecycle({ exit });
		life.onShutdown("db", () => {
			throw new Error("pool did not close");
		});
		life.onShutdown("http", () => {});
		await life.shutdown(0, silent);
		expect(exit).toHaveBeenCalledWith(1);
	});

	it("exits with the given code", async () => {
		const exit = vi.fn();
		await createLifecycle({ exit }).shutdown(3, silent);
		expect(exit).toHaveBeenCalledWith(3);
	});

	it("runs every drain hook before any close hook, whenever each registered", async () => {
		const order: string[] = [];
		const life = createLifecycle({ exit: () => {} });
		life.onShutdown("database", () => void order.push("database"), { phase: "close" });
		life.onShutdown("api-http", () => void order.push("api-http"));
		// a connection opened lazily, on the first request, after the server's hook
		life.onShutdown("redis", () => void order.push("redis"), { phase: "close" });
		life.onShutdown("worker", () => void order.push("worker"), { phase: "drain" });
		await life.shutdown(0, silent);
		expect(order).toEqual(["worker", "api-http", "redis", "database"]);
	});

	it("gives up on a hung hook after its timeout, counts it failed and runs the rest", async () => {
		vi.useFakeTimers();
		const exit = vi.fn();
		const ran: string[] = [];
		const life = createLifecycle({ exit, hookTimeoutMs: 1000 });
		life.onShutdown("db", () => void ran.push("db"), { phase: "close" });
		life.onShutdown("http", () => new Promise<void>(() => {}));
		life.onShutdown("quick", () => new Promise<void>(() => {}), { timeoutMs: 50 });
		const done = life.shutdown(0, silent);
		await vi.advanceTimersByTimeAsync(1050);
		await done;
		expect(ran).toEqual(["db"]);
		expect(exit).toHaveBeenCalledWith(1);
	});

	it("makes a second shutdown() wait for the first instead of exiting before the hooks ran", async () => {
		const exit = vi.fn();
		const life = createLifecycle({ exit });
		let release: () => void = () => {};
		life.onShutdown(
			"slow",
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		const first = life.shutdown(0, silent);
		const second = life.shutdown(2, silent);
		await new Promise((r) => setTimeout(r, 10));
		expect(exit).not.toHaveBeenCalled();
		release();
		await Promise.all([first, second]);
		expect(exit).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(2);
	});

	it("reports shutting down from the moment shutdown starts", async () => {
		const life = createLifecycle({ exit: () => {} });
		expect(life.isShuttingDown()).toBe(false);
		const done = life.shutdown(0, silent);
		expect(life.isShuttingDown()).toBe(true);
		await done;
	});

	it("registers signal listeners once however often handleSignals is called", async () => {
		const exit = vi.fn();
		const ran: string[] = [];
		const life = createLifecycle({ exit });
		life.onShutdown("api-http", () => void ran.push("api-http"));
		const before = { SIGTERM: process.listeners("SIGTERM"), SIGINT: process.listeners("SIGINT") };
		life.handleSignals(silent);
		life.handleSignals(silent);
		expect(process.listenerCount("SIGTERM")).toBe(before.SIGTERM.length + 1);
		expect(process.listenerCount("SIGINT")).toBe(before.SIGINT.length + 1);
		process.emit("SIGTERM");
		await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
		expect(ran).toEqual(["api-http"]);
		expect(exit).toHaveBeenCalledWith(0);
		for (const listener of process.listeners("SIGINT"))
			if (!before.SIGINT.includes(listener)) process.off("SIGINT", listener);
	});
});
