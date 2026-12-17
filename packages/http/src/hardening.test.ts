import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import {
	clientIp,
	createApp,
	etagMatches,
	type HttpEnv,
	handleErrors,
	idempotency,
	jsonWithEtag,
	memoryIdempotencyStore,
	redactSecretPaths,
	requireOriginSecret,
	weakEtag,
} from "./index.ts";

const logger = pino({ level: "silent" });
const app = (options: Partial<Parameters<typeof createApp<HttpEnv>>[0]> = {}) =>
	createApp<HttpEnv>({ logger, bodyLimitBytes: 4096, ...options });

describe("trustProxy + clientIp(c)", () => {
	it("uses the app's proxy config when called without options", async () => {
		const a = app({ trustProxy: { trustedHeader: "cf-connecting-ip" } });
		a.get("/", (c) => c.text(clientIp(c) ?? "none"));
		const res = await a.request("/", { headers: { "cf-connecting-ip": "203.0.113.5" } });
		expect(await res.text()).toBe("203.0.113.5");
	});

	it("counts X-Forwarded-For hops from the right", async () => {
		const a = app({ trustProxy: { trustedHops: 1 } });
		a.get("/", (c) => c.text(clientIp(c) ?? "none"));
		const res = await a.request("/", { headers: { "x-forwarded-for": "6.6.6.6, 198.51.100.2" } });
		expect(await res.text()).toBe("198.51.100.2");
	});

	it("without config, trusts no header", async () => {
		const a = app();
		a.get("/", (c) => c.text(clientIp(c) ?? "none"));
		const res = await a.request("/", { headers: { "cf-connecting-ip": "203.0.113.5" } });
		expect(await res.text()).toBe("none");
	});

	it("logs the caller's address once configured, and the redacted path", async () => {
		const lines: object[] = [];
		const capture = {
			...logger,
			child: () => ({ info: (e: object) => lines.push(e), error: vi.fn(), warn: vi.fn() }),
		};
		const a = createApp<HttpEnv>({
			logger: capture as never,
			bodyLimitBytes: 1024,
			trustProxy: { trustedHeader: "x-real-ip" },
			redactPath: redactSecretPaths(["/invitations/:code"]),
		});
		a.get("/invitations/:code", (c) => c.text("ok"));
		await a.request("/invitations/SECRET1", { headers: { "x-real-ip": "192.0.2.9" } });
		expect(lines[0]).toMatchObject({ path: "/invitations/:code", ip: "192.0.2.9" });
	});
});

describe("requireOriginSecret", () => {
	const secret = "s".repeat(40);
	function guarded(s: string | string[] | undefined) {
		const a = app();
		a.use(requireOriginSecret({ secret: s }));
		a.get("/x", (c) => c.text("ok"));
		handleErrors(a);
		return a;
	}

	it("refuses requests without the secret and lets the right one through", async () => {
		const a = guarded(secret);
		expect((await a.request("/x")).status).toBe(403);
		expect((await a.request("/x", { headers: { "x-origin-secret": "wrong" } })).status).toBe(403);
		expect((await a.request("/x", { headers: { "x-origin-secret": secret } })).status).toBe(200);
	});

	it("accepts any secret while rotating, skips /health, and is a no-op unset", async () => {
		const a = guarded(["old-secret", secret]);
		expect((await a.request("/x", { headers: { "x-origin-secret": "old-secret" } })).status).toBe(
			200,
		);
		expect((await a.request("/health")).status).toBe(200);
		expect((await guarded(undefined).request("/x")).status).toBe(200);
	});
});

describe("redactSecretPaths", () => {
	const redact = redactSecretPaths([
		"/api/invitations/:code",
		{ path: "/api/orgs/:orgId/invites/:token", secret: ["token"] },
	]);

	it("hides secret parameters in paths, URLs and span names", () => {
		expect(redact("/api/invitations/ABC/accept")).toBe("/api/invitations/:code/accept");
		expect(redact("https://x.test/api/invitations/ABC?lang=ar")).toBe(
			"https://x.test/api/invitations/:code?lang=ar",
		);
		expect(redact("GET /api/invitations/ABC")).toBe("GET /api/invitations/:code");
		expect(redact("/api/orgs/o1/invites/T0K")).toBe("/api/orgs/o1/invites/:token");
	});

	it("leaves other paths alone and matches whole segments only", () => {
		expect(redact("/api/events/e1/invitations")).toBe("/api/events/e1/invitations");
		expect(redact("/api/invitations-old/x")).toBe("/api/invitations-old/x");
	});

	it("refuses patterns that name no or unknown parameters", () => {
		expect(() => redactSecretPaths(["/api/x"])).toThrow();
		expect(() => redactSecretPaths([{ path: "/a/:id", secret: ["code"] }])).toThrow();
	});
});

describe("idempotency", () => {
	function setup(handler?: () => Promise<void>) {
		const store = memoryIdempotencyStore();
		let calls = 0;
		const a = app();
		a.use("/orders", idempotency({ store, scope: (c) => c.req.header("x-user") }));
		a.post("/orders", async (c) => {
			calls++;
			await handler?.();
			const body = await c.req.json<Record<string, unknown>>();
			return c.json({ id: calls, ...body }, 201);
		});
		handleErrors(a);
		const post = (body: object, key = "k1", user = "u1") =>
			a.request("/orders", {
				method: "POST",
				headers: { "content-type": "application/json", "idempotency-key": key, "x-user": user },
				body: JSON.stringify(body),
			});
		return { post, calls: () => calls };
	}

	it("replays the first response for a retry with the same key and body", async () => {
		const { post, calls } = setup();
		const first = await post({ qty: 1 });
		const again = await post({ qty: 1 });
		expect(first.status).toBe(201);
		expect(again.status).toBe(201);
		expect(await again.json()).toEqual(await first.json());
		expect(again.headers.get("idempotent-replayed")).toBe("true");
		expect(calls()).toBe(1);
	});

	it("422 when the key comes back with another body; other callers' keys never meet", async () => {
		const { post, calls } = setup();
		await post({ qty: 1 });
		const reused = await post({ qty: 2 });
		expect(reused.status).toBe(422);
		expect(await reused.json()).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
		expect((await post({ qty: 1 }, "k1", "u2")).status).toBe(201);
		expect(calls()).toBe(2);
	});

	it("409 while the first request is still running", async () => {
		let release!: () => void;
		const { post } = setup(() => new Promise<void>((r) => (release = r)));
		const first = post({ qty: 1 });
		await new Promise((r) => setTimeout(r, 10));
		const concurrent = await post({ qty: 1 });
		expect(concurrent.status).toBe(409);
		expect(await concurrent.json()).toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT" });
		release();
		expect((await first).status).toBe(201);
	});

	it("does not keep 5xx responses, so the request can be retried", async () => {
		let fail = true;
		const { post, calls } = setup(async () => {
			if (fail) {
				fail = false;
				throw new Error("boom");
			}
		});
		expect((await post({ qty: 1 })).status).toBe(500);
		expect((await post({ qty: 1 })).status).toBe(201);
		expect(calls()).toBe(2);
	});

	it("keeps callers apart even when scope and key contain ':'", async () => {
		const { post, calls } = setup();
		expect((await post({ qty: 1 }, "b:c", "a")).status).toBe(201);
		const other = await post({ qty: 1 }, "c", "a:b");
		expect(other.status).toBe(201);
		expect(other.headers.get("idempotent-replayed")).toBeNull();
		expect(calls()).toBe(2);
	});

	it("does not keep responses over maxBodyBytes or event streams, and releases their keys", async () => {
		const store = memoryIdempotencyStore();
		let calls = 0;
		const a = app();
		a.use("*", idempotency({ store, scope: () => "u1", maxBodyBytes: 64 }));
		a.post("/big", (c) => {
			calls++;
			return c.text("x".repeat(10_000));
		});
		a.post("/sse", (c) => {
			calls++;
			return c.body("data: hi\n\n", 200, { "content-type": "text/event-stream" });
		});
		const send = (path: string) =>
			a.request(path, { method: "POST", headers: { "idempotency-key": "k" } });
		const big = await send("/big");
		expect((await big.text()).length).toBe(10_000);
		expect((await send("/big")).headers.get("idempotent-replayed")).toBeNull();
		expect((await send("/sse")).status).toBe(200);
		expect((await send("/sse")).headers.get("idempotent-replayed")).toBeNull();
		expect(calls).toBe(4);
	});

	it("keys expire after ttlMs", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const store = memoryIdempotencyStore();
			await store.set("k", { a: 1 }, { ttlMs: 1000 });
			vi.setSystemTime(Date.now() + 1001);
			expect(await store.get("k")).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("jsonWithEtag", () => {
	it("sends a weak ETag and answers 304 when If-None-Match names it", async () => {
		const a = app();
		a.get("/r", (c) => jsonWithEtag(c, { name: "x" }));
		a.get("/v", (c) => jsonWithEtag(c, { name: "y" }, { version: 7 }));
		const first = await a.request("/r");
		const etag = first.headers.get("etag") ?? "";
		expect(etag).toMatch(/^W\/"/);
		expect(await first.json()).toEqual({ name: "x" });
		const again = await a.request("/r", { headers: { "if-none-match": etag } });
		expect(again.status).toBe(304);
		expect(await again.text()).toBe("");
		expect((await a.request("/v")).headers.get("etag")).toBe(weakEtag(7));
	});

	it("compares weakly, lists and *", () => {
		const tag = weakEtag("v1");
		expect(etagMatches(`"x", ${tag.slice(2)}`, tag)).toBe(true);
		expect(etagMatches("*", tag)).toBe(true);
		expect(etagMatches('W/"other"', tag)).toBe(false);
		expect(etagMatches(undefined, tag)).toBe(false);
	});
});
