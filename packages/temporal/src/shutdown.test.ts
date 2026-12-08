import { onShutdown, shutdown } from "@tatara/core";
import { describe, expect, it, vi } from "vitest";
import { createTemporal } from "./client.ts";

// Its own file: shutdown() runs once per process.
describe("the temporal client on shutdown", () => {
	it("closes after the HTTP server drained, though it connected after the server started", async () => {
		const order: string[] = [];
		onShutdown("api-http", () => void order.push("api-http"));
		const connection = { close: vi.fn(async () => void order.push("temporal client")) };
		const temporal = createTemporal(
			{ address: "localhost:7233", namespace: "default", taskQueue: "app" },
			{ connect: vi.fn().mockResolvedValue(connection) },
		);
		await temporal.client();
		const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		await shutdown(0);
		expect(order).toEqual(["api-http", "temporal client"]);
		exit.mockRestore();
	});
});
