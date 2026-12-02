import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { collect, listObjects, localStorage, type Storage } from "./index.ts";
import { createUploadForm, finalizeUpload, quarantineKey } from "./uploads.ts";

const tmp = async () => localStorage(await mkdtemp(join(tmpdir(), "storage-")));
const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 9, 0, 0, 0,
	9, 8, 6,
]);
const policy = { allowedTypes: ["image/png", "image/svg+xml"], maxBytes: 100_000 };
const text = (b: Uint8Array | null) => new TextDecoder().decode(b ?? new Uint8Array());

async function* chunks(...parts: string[]) {
	for (const p of parts) yield new TextEncoder().encode(p);
}

describe("local streaming and paging", () => {
	it("streams in and out, with ranges, and stats", async () => {
		const store = await tmp();
		expect(await store.putStream("a/b.txt", chunks("hello ", "world"))).toEqual({ size: 11 });
		expect(await store.stat("a/b.txt")).toMatchObject({ size: 11 });
		expect(await store.stat("nope")).toBeNull();
		expect(await new Response(await store.getStream("a/b.txt")).text()).toBe("hello world");
		expect(await new Response(await store.getStream("a/b.txt", { start: 6, end: 8 })).text()).toBe(
			"wor",
		);
		expect(await store.getStream("missing.txt")).toBeNull();
		await store.putStream("c.txt", new Response("web").body as ReadableStream<Uint8Array>);
		expect(text(await store.get("c.txt"))).toBe("web");
	});

	it("leaves nothing behind when a stream fails", async () => {
		const store = await tmp();
		async function* broken() {
			yield new TextEncoder().encode("half");
			throw new Error("client went away");
		}
		await expect(store.putStream("x.txt", broken())).rejects.toThrow("client went away");
		expect(await store.list()).toEqual([]);
	});

	it("pages with a cursor and iterates every page", async () => {
		const store = await tmp();
		for (const k of ["p/1", "p/2", "p/3", "q/1"]) await store.put(k, k);
		const first = await store.listPage("p/", { limit: 2 });
		expect(first.objects.map((o) => o.key)).toEqual(["p/1", "p/2"]);
		const second = await store.listPage("p/", {
			limit: 2,
			...(first.cursor ? { cursor: first.cursor } : {}),
		});
		expect(second).toMatchObject({ objects: [{ key: "p/3" }] });
		expect(second.cursor).toBeUndefined();
		expect((await collect(store.objects("p/", { pageSize: 1 }))).map((o) => o.key)).toEqual([
			"p/1",
			"p/2",
			"p/3",
		]);
	});

	it("listObjects falls back to list() for an app's own driver", async () => {
		const own = { list: vi.fn(async () => [{ key: "a" }]) } as unknown as Storage;
		expect(await collect(listObjects(own, "x/"))).toEqual([{ key: "a" }]);
		expect(own.list).toHaveBeenCalledWith("x/");
	});
});

describe("createUploadForm", () => {
	it("signs the policy's size limit for an allowed type, and refuses other types", async () => {
		const uploadForm = vi.fn(async () => ({ url: "u", fields: {}, expiresAt: new Date() }));
		const store = { uploadForm } as unknown as Storage;
		const form = await createUploadForm(
			store,
			"k",
			{ ...policy, minBytes: 10 },
			{ contentType: "image/png" },
		);
		expect(form.uploadKey).toBe("_uploads/k");
		expect(uploadForm).toHaveBeenCalledWith("_uploads/k", {
			contentType: "image/png",
			maxBytes: 100_000,
			minBytes: 10,
		});
		await expect(
			createUploadForm(store, "k", policy, { contentType: "text/html" }),
		).rejects.toThrow(/not allowed/);
		await expect(
			createUploadForm(await tmp(), "k", policy, { contentType: "image/png" }),
		).rejects.toThrow(/no form uploads/);
	});
});

describe("finalizeUpload", () => {
	const q = (key: string) => quarantineKey(key);

	it("promotes a matching upload from quarantine to its key", async () => {
		const store = await tmp();
		await store.put(q("u/a.png"), PNG);
		expect(
			await finalizeUpload(
				store,
				"u/a.png",
				{ ...policy, maxImageDimensions: { width: 10, height: 10 } },
				{ declaredType: "image/png" },
			),
		).toMatchObject({
			ok: true,
			key: "u/a.png",
			type: "image/png",
			size: PNG.byteLength,
			width: 9,
		});
		expect(await store.get("u/a.png")).toEqual(PNG);
		// nothing is left in quarantine or in the server's own checking area
		expect((await store.list()).map((o) => o.key)).toEqual(["u/a.png"]);
	});

	it("a form re-used after finalize cannot change the promoted file", async () => {
		const store = await tmp();
		await store.put(q("u/a.png"), PNG);
		expect(await finalizeUpload(store, "u/a.png", policy)).toMatchObject({ ok: true });
		// the client still holds a valid form for the quarantine key and uploads again
		await store.put(q("u/a.png"), "<html><script>alert(1)</script></html>");
		expect(await store.get("u/a.png")).toEqual(PNG);
		expect(await finalizeUpload(store, "u/a.png", policy)).toMatchObject({
			ok: false,
			code: "TYPE_NOT_ALLOWED",
		});
		expect(await store.get("u/a.png")).toEqual(PNG);
	});

	it("promotes the bytes it checked even when the upload is swapped mid-check", async () => {
		const store = await tmp();
		await store.put(q("u/a.png"), PNG);
		const getStream = store.getStream.bind(store);
		// the client overwrites its upload while the server reads the checked copy
		vi.spyOn(store, "getStream").mockImplementation(async (key, range) => {
			await store.put(q("u/a.png"), "<html><script>alert(1)</script></html>");
			return getStream(key, range);
		});
		expect(await finalizeUpload(store, "u/a.png", policy)).toMatchObject({ ok: true });
		expect(await store.get("u/a.png")).toEqual(PNG);
	});

	it("deletes an upload that is not what it claimed, unless told not to, and never writes the key", async () => {
		const store = await tmp();
		await store.put(q("u/a.png"), "<html><script>alert(1)</script></html>");
		expect(
			await finalizeUpload(store, "u/a.png", policy, {
				declaredType: "image/png",
				deleteOnFailure: false,
			}),
		).toMatchObject({
			ok: false,
			code: "TYPE_NOT_ALLOWED",
		});
		expect(await store.stat(q("u/a.png"))).not.toBeNull();
		await finalizeUpload(store, "u/a.png", policy);
		expect(await store.list()).toEqual([]);
	});

	it("refuses an oversized object from its stored size alone", async () => {
		const store = await tmp();
		await store.put(q("big"), new Uint8Array(2000));
		const getStream = vi.spyOn(store, "getStream");
		expect(await finalizeUpload(store, "big", { ...policy, maxBytes: 1000 })).toMatchObject({
			code: "FILE_TOO_LARGE",
		});
		expect(getStream).not.toHaveBeenCalled();
		expect(await store.list()).toEqual([]);
	});

	it("fails when the size stored differs from the bytes read", async () => {
		const store = await tmp();
		await store.put(q("u/a.png"), PNG);
		const stat = store.stat.bind(store);
		vi.spyOn(store, "stat").mockImplementation(async (key) => {
			const info = await stat(key);
			return info && { ...info, size: info.size + 10 };
		});
		expect(await finalizeUpload(store, "u/a.png", policy)).toMatchObject({
			ok: false,
			code: "UPLOAD_CHANGED",
		});
		expect(await store.stat("u/a.png")).toBeNull();
	});

	it("reads a whole SVG past the sniffed head and promotes the sanitized one", async () => {
		const store = await tmp();
		const padding = "<g></g>".repeat(20_000);
		const big = { ...policy, maxBytes: 1_000_000 };
		await store.put(
			q("s.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg">${padding}<script>x</script></svg>`,
		);
		expect(await finalizeUpload(store, "s.svg", big, { deleteOnFailure: false })).toMatchObject({
			code: "SVG_UNSAFE",
		});
		const ok = await finalizeUpload(store, "s.svg", { ...big, svg: { sanitize: true } });
		expect(ok).toMatchObject({ ok: true, contentType: "image/svg+xml; charset=utf-8" });
		expect(text(await store.get("s.svg"))).not.toContain("script");
	});

	it("finds an <svg> root after a prolog longer than the sniffed head", async () => {
		const store = await tmp();
		const prolog = `<!--${"x".repeat(100_000)}-->`;
		const textPolicy = { allowedTypes: ["text/plain", "image/svg+xml"], maxBytes: 1_000_000 };
		await store.put(
			q("t.txt"),
			`${prolog}<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
		);
		expect(
			await finalizeUpload(store, "t.txt", textPolicy, { declaredType: "text/plain" }),
		).toMatchObject({
			ok: false,
			code: "TYPE_MISMATCH",
		});
		expect(await store.stat("t.txt")).toBeNull();
	});

	it("is NOT_FOUND when nothing was uploaded", async () => {
		expect(await finalizeUpload(await tmp(), "none", policy)).toMatchObject({
			ok: false,
			code: "NOT_FOUND",
		});
	});
});

/** Keeps each object's Content-Type, as bucket drivers do; `copyKeepsType` mimics one that ignores the override. */
function typedStore({ copyKeepsType = false } = {}) {
	const objects = new Map<string, { body: Uint8Array; type?: string }>();
	const store: Storage = {
		async put(key, body, contentType) {
			const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
			objects.set(key, { body: bytes, ...(contentType ? { type: contentType } : {}) });
		},
		async get(key) {
			return objects.get(key)?.body ?? null;
		},
		async delete(key) {
			objects.delete(key);
		},
		url: async (key) => key,
		uploadUrl: async (key) => key,
		list: async () => [...objects.keys()].map((key) => ({ key })),
		async copy(from, to, options) {
			const o = objects.get(from);
			if (!o) throw new Error("missing");
			const type = copyKeepsType ? o.type : (options?.contentType ?? o.type);
			objects.set(to, { body: o.body, ...(type ? { type } : {}) });
		},
		async stat(key) {
			const o = objects.get(key);
			return o ? { size: o.body.byteLength, ...(o.type ? { contentType: o.type } : {}) } : null;
		},
		async getStream(key, range) {
			const o = objects.get(key);
			if (!o) return null;
			return new Response(
				o.body.subarray(range?.start ?? 0, (range?.end ?? o.body.byteLength - 1) + 1) as BlobPart,
			).body;
		},
	};
	return { store, objects };
}

describe("finalizeUpload stores the validated type, not the client's", () => {
	const textPolicy = { allowedTypes: ["text/plain", "image/png"], maxBytes: 1_000_000 };

	it("text uploaded as text/html is promoted as text/plain", async () => {
		const { store, objects } = typedStore();
		await store.put(quarantineKey("t.txt"), "<html><script>alert(1)</script></html>", "text/html");
		expect(await finalizeUpload(store, "t.txt", textPolicy)).toMatchObject({
			ok: true,
			contentType: "text/plain; charset=utf-8",
		});
		expect(objects.get("t.txt")?.type).toBe("text/plain; charset=utf-8");
	});

	it("a large binary promoted by copy gets the validated type", async () => {
		const { store, objects } = typedStore();
		const big = new Uint8Array(200_000);
		big.set(PNG);
		await store.put(quarantineKey("a.png"), big, "image/svg+xml");
		expect(await finalizeUpload(store, "a.png", textPolicy)).toMatchObject({
			ok: true,
			contentType: "image/png",
		});
		expect(objects.get("a.png")?.type).toBe("image/png");
	});

	it("refuses a driver whose copy keeps the client's type", async () => {
		const { store, objects } = typedStore({ copyKeepsType: true });
		const big = new Uint8Array(200_000);
		big.set(PNG);
		await store.put(quarantineKey("a.png"), big, "text/html");
		await expect(finalizeUpload(store, "a.png", textPolicy)).rejects.toThrow(
			/kept Content-Type text\/html/,
		);
		expect(objects.has("a.png")).toBe(false);
	});
});
