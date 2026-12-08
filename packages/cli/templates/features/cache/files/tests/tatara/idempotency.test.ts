import { createRoute } from "@hono/zod-openapi";
import { createRouter, handleErrors } from "@tatara/http";
import { describe, expect, it } from "vitest";
import { idempotent } from "#core/http/idempotency";

describe("idempotent", () => {
	it("replays the first response for a retried Idempotency-Key", async () => {
		let created = 0;
		const app = createRouter();
		app.openapi(
			createRoute({
				method: "post",
				path: "/orders",
				middleware: [idempotent({ scope: (c) => c.req.header("x-who") })],
				responses: { 201: { description: "Created" } },
			}),
			(c) => c.json({ id: ++created }, 201),
		);
		handleErrors(app);
		const key = crypto.randomUUID();
		const send = () =>
			app.request("/orders", { method: "POST", headers: { "x-who": "a", "idempotency-key": key } });
		const first = await send();
		const retry = await send();
		expect(retry.status).toBe(201);
		expect(await retry.json()).toEqual(await first.json());
		expect(retry.headers.get("idempotent-replayed")).toBe("true");
		expect(created).toBe(1);
	});
});
