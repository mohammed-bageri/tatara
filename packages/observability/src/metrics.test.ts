import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { context, logs, metrics, propagation, trace } from "@opentelemetry/api";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
	counter,
	gauge,
	histogram,
	httpTracing,
	instrumentMailer,
	startTelemetry,
} from "./index.ts";

/** An OTLP/HTTP receiver that keeps what it's sent. */
async function receiver() {
	const received: { path: string; body: string }[] = [];
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk: Buffer) => {
			body += chunk.toString();
		});
		req.on("end", () => {
			received.push({ path: req.url ?? "", body });
			res.writeHead(200, { "content-type": "application/json" }).end("{}");
		});
	});
	await new Promise<void>((r) => server.listen(0, r));
	cleanups.push(() => server.close());
	return {
		bodies: (path: string) =>
			received
				.filter((r) => r.path === path)
				.map((r) => r.body)
				.join(""),
		paths: () => received.map((r) => r.path),
		url: `http://localhost:${(server.address() as AddressInfo).port}`,
	};
}

const cleanups: (() => unknown)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	for (const api of [trace, metrics, logs, context, propagation]) api.disable();
});

// declared before any SDK starts, as an app's module-level instruments are
const placed = counter("orders.placed", { description: "orders" });
const latency = histogram("orders.latency", { unit: "s" });
const depth = gauge("queue.depth");

describe("metrics", () => {
	it("exports app, HTTP and email metrics over OTLP with the traces", async () => {
		const otlp = await receiver();
		// used before the SDK starts: goes nowhere, and must not pin the instrument to the no-op meter
		placed.add(1);
		const sdk = startTelemetry({
			serviceName: "test-app",
			endpoint: otlp.url,
			autoInstrument: false,
			metricsIntervalMs: 60_000,
			logs: false,
		});
		placed.add(2, { plan: "pro" });
		latency.record(0.25);
		depth.record(7);
		const app = new Hono();
		app.use(httpTracing("test-app"));
		app.get("/orders/:id", (c) => c.text("ok"));
		const invoices = new Hono();
		invoices.get("/:id", (c) => c.text("ok"));
		app.route("/api/invoices", invoices);
		expect((await app.request("/orders/1")).status).toBe(200);
		expect((await app.request("/api/invoices/7")).status).toBe(200);
		expect((await app.request("/missing/123")).status).toBe(404);
		const mailer = instrumentMailer(
			{
				async send(message: { to: string }) {
					if (message.to === "bad") throw new Error("rejected");
					return { id: "m1" };
				},
			},
			{ driver: "console" },
		);
		expect(await mailer.send({ to: "a@b.c" })).toEqual({ id: "m1" });
		await expect(mailer.send({ to: "bad" })).rejects.toThrow("rejected");
		await sdk?.shutdown();
		const exported = otlp.bodies("/v1/metrics");
		for (const name of [
			"orders.placed",
			"orders.latency",
			"queue.depth",
			"http.server.request.duration",
			"tatara.email.sent",
			"tatara.email.send.duration",
		])
			expect(exported).toContain(`"${name}"`);
		expect(exported).toContain('"/orders/:id"');
		// a mounted router keeps its full pattern; a 404 stays one bounded series, not its URL
		expect(exported).toContain('"/api/invoices/:id"');
		expect(exported).not.toContain("/missing/123");
		expect(exported).toContain('"failed"');
		// logs: false exports none
		expect(otlp.paths()).not.toContain("/v1/logs");
	});

	it("records nothing and throws nothing without an SDK", () => {
		expect(() => placed.add(1)).not.toThrow();
		expect(() => depth.record(1)).not.toThrow();
	});
});

describe("logs", () => {
	it("sends log records to the endpoint with logs: true", async () => {
		const otlp = await receiver();
		const sdk = startTelemetry({
			serviceName: "test-app",
			endpoint: otlp.url,
			autoInstrument: false,
			logs: true,
		});
		logs.getLogger("test").emit({ body: "hello from a log line", severityText: "INFO" });
		await sdk?.shutdown();
		expect(otlp.bodies("/v1/logs")).toContain("hello from a log line");
	});
});
