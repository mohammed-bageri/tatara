import type { AddressInfo } from "node:net";
import { OpenAPIHono } from "@hono/zod-openapi";
import { onShutdown, runReadinessChecks, shutdown } from "@tatara/core";
import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import type { HttpEnv } from "./app.ts";
import { startServer } from "./server.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Its own file: shutdown() runs once per process.
describe("startServer on shutdown", () => {
	it("drains in-flight requests before lazily opened connections close, and drops a hung one", async () => {
		const order: string[] = [];
		const app = new OpenAPIHono<HttpEnv>();
		app.get("/slow", async (c) => {
			await wait(150);
			order.push("slow request done");
			return c.text("done");
		});
		app.get("/hang", () => new Promise<Response>(() => {}));
		const logger = pino({ level: "silent" });
		const server = startServer(app, { port: 0, name: "api", logger, drainTimeoutMs: 300 });
		// a second app in the same process, as an api and admin server share one
		startServer(new OpenAPIHono<HttpEnv>(), {
			port: 0,
			name: "admin",
			logger,
			drainTimeoutMs: 300,
		});
		await new Promise<void>((r) => (server.listening ? r() : server.once("listening", r)));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		// the first request opens the Redis connection, after the server's hook was registered
		onShutdown("redis", () => void order.push("redis closed"), { phase: "close" });
		const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

		const slow = fetch(`${base}/slow`).then((r) => r.text());
		const hung = fetch(`${base}/hang`).then(
			() => "answered",
			() => "dropped",
		);
		await wait(30);
		const started = Date.now();
		const done = shutdown(0);
		expect((await runReadinessChecks()).ready).toBe(false);
		await done;

		expect(await slow).toBe("done");
		expect(await hung).toBe("dropped");
		expect(order).toEqual(["slow request done", "redis closed"]);
		expect(Date.now() - started).toBeLessThan(2_000);
		expect(exit).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(0);
		exit.mockRestore();
	});
});
