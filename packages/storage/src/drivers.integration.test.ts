/**
 * Drivers against real servers; each block runs only when its endpoint is set, e.g.
 *   docker run -d --rm -p 29400:9000 -e RUSTFS_ACCESS_KEY=itadmin -e RUSTFS_SECRET_KEY=itadmin-secret rustfs/rustfs:1.0.1
 *   docker run -d --rm -p 29443:4443 fsouza/fake-gcs-server -scheme http -port 4443 -external-url http://localhost:29443
 *   STORAGE_IT_S3=http://localhost:29400 STORAGE_IT_GCS=http://localhost:29443 pnpm vitest run packages/storage
 */
import { S3Client } from "@aws-sdk/client-s3";
import { Storage as GcsClient } from "@google-cloud/storage";
import { describe, expect, it } from "vitest";
import { gcsStorage } from "./gcs.ts";
import {
	collect,
	createUploadForm,
	finalizeUpload,
	quarantineKey,
	type UploadForm,
} from "./index.ts";
import { s3ClientConfig, s3Storage } from "./s3.ts";

const S3 = process.env.STORAGE_IT_S3;
const GCS = process.env.STORAGE_IT_GCS;
const MiB = 1024 * 1024;
const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0,
	4, 8, 6,
]);
const run = crypto.randomUUID().slice(0, 8);
const policy = { allowedTypes: ["image/png"], maxBytes: 1000 };

function post(form: UploadForm, file: Uint8Array, type: string) {
	const data = new FormData();
	for (const [k, v] of Object.entries(form.fields)) data.append(k, v);
	data.append("file", new Blob([file as BlobPart], { type }));
	return fetch(form.url, { method: "POST", body: data });
}

async function* filler(total: number, chunk = MiB) {
	for (let sent = 0; sent < total; sent += chunk)
		yield new Uint8Array(Math.min(chunk, total - sent)).fill(sent / chunk);
}

describe.skipIf(!S3)("s3Storage on an S3 server", () => {
	const store = s3Storage({
		client: new S3Client(
			s3ClientConfig({
				provider: "minio",
				endpoint: S3 ?? "http://unset.invalid",
				accessKeyId: "itadmin",
				secretAccessKey: "itadmin-secret",
			}),
		),
		bucket: `it-${run}`,
		createBucket: true,
	});

	it("form uploads enforce size and type, and finalize promotes only checked bytes", async () => {
		await store.ensureBucket();
		const key = `u/${run}.png`;
		const form = await createUploadForm(store, key, policy, { contentType: "image/png" });
		expect((await post(form, new Uint8Array(2000), "image/png")).ok).toBe(false);
		// the signed policy pins Content-Type: a form claiming another type is refused
		const retyped = { ...form, fields: { ...form.fields, "Content-Type": "text/html" } };
		expect((await post(retyped, PNG, "text/html")).ok).toBe(false);
		expect((await post(form, PNG, "image/png")).status).toBe(204);
		expect(await store.stat(key)).toBeNull();
		expect(await finalizeUpload(store, key, policy, { declaredType: "image/png" })).toMatchObject({
			ok: true,
			key,
			size: PNG.byteLength,
		});
		// the form still works, but only ever writes the quarantine key
		expect((await post(form, new TextEncoder().encode("<html>"), "image/png")).status).toBe(204);
		expect(await store.get(key)).toEqual(PNG);
		expect(await finalizeUpload(store, key, policy)).toMatchObject({
			ok: false,
			code: "TYPE_NOT_ALLOWED",
		});
		expect(await store.get(key)).toEqual(PNG);
		expect(await store.stat(form.uploadKey)).toBeNull();
	});

	it("promotes with the validated Content-Type, not the one the client sent", async () => {
		const small = `t/${run}.txt`;
		const asHtml = await store.uploadForm(quarantineKey(small), {
			contentType: "text/html",
			maxBytes: 1000,
		});
		expect(
			(await post(asHtml, new TextEncoder().encode("<script>alert(1)</script>"), "text/html"))
				.status,
		).toBe(204);
		expect(
			await finalizeUpload(store, small, { allowedTypes: ["text/plain"], maxBytes: 1000 }),
		).toMatchObject({ ok: true });
		expect((await store.stat(small))?.contentType).toBe("text/plain; charset=utf-8");
		// larger than the sniffed head, so promoted by a server-side copy
		const big = `t/${run}.png`;
		const png = new Uint8Array(200_000);
		png.set(PNG);
		const asSvg = await store.uploadForm(quarantineKey(big), {
			contentType: "image/svg+xml",
			maxBytes: 300_000,
		});
		expect((await post(asSvg, png, "image/svg+xml")).status).toBe(204);
		expect(
			await finalizeUpload(store, big, { allowedTypes: ["image/png"], maxBytes: 300_000 }),
		).toMatchObject({ ok: true });
		expect((await store.stat(big))?.contentType).toBe("image/png");
	});

	it("multipart: presigned parts, then complete", async () => {
		const key = `big/${run}.bin`;
		const upload = await store.createMultipartUpload(key, {
			contentType: "application/octet-stream",
		});
		const parts = [];
		for (const [i, size] of [5 * MiB, 1024].entries()) {
			const res = await fetch(await store.partUrl(key, upload.uploadId, i + 1), {
				method: "PUT",
				body: new Uint8Array(size).fill(i),
			});
			expect(res.ok).toBe(true);
			parts.push({ partNumber: i + 1, etag: res.headers.get("etag") ?? "" });
		}
		await store.completeMultipartUpload(key, upload.uploadId, parts);
		expect(await store.stat(key)).toMatchObject({ size: 5 * MiB + 1024 });
		const aborted = await store.createMultipartUpload(`big/${run}-x.bin`);
		await store.abortMultipartUpload(`big/${run}-x.bin`, aborted.uploadId);
	});

	it("streams in parts and back, ranges, and pages", async () => {
		const key = `s/${run}.bin`;
		expect(await store.putStream(key, filler(11 * MiB), { partSize: 5 * MiB })).toEqual({
			size: 11 * MiB,
		});
		expect(await store.stat(key)).toMatchObject({ size: 11 * MiB });
		const tail = new Uint8Array(
			await new Response(
				await store.getStream(key, { start: 10 * MiB, end: 10 * MiB + 3 }),
			).arrayBuffer(),
		);
		expect([...tail]).toEqual([10, 10, 10, 10]);
		for (const n of [1, 2, 3]) await store.put(`p/${n}`, "x");
		expect((await store.listPage("p/", { limit: 2 })).cursor).toBeDefined();
		expect((await collect(store.objects("p/", { pageSize: 2 }))).map((o) => o.key)).toEqual([
			"p/1",
			"p/2",
			"p/3",
		]);
		expect(await store.getStream("p/none")).toBeNull();
	});
});

describe.skipIf(!GCS)("gcsStorage on fake-gcs-server", () => {
	const client = new GcsClient({ apiEndpoint: GCS ?? "http://unset.invalid", projectId: "it" });
	const store = gcsStorage({ client, bucket: `it-${run}`, createBucket: true });

	it("streams, stats, ranges and pages", async () => {
		await store.ensureBucket();
		expect(
			await store.putStream(`s/${run}.bin`, filler(3 * MiB), {
				partSize: MiB,
				contentType: "application/octet-stream",
			}),
		).toEqual({ size: 3 * MiB });
		expect(await store.stat(`s/${run}.bin`)).toMatchObject({
			size: 3 * MiB,
			contentType: "application/octet-stream",
		});
		const range = new Uint8Array(
			await new Response(
				await store.getStream(`s/${run}.bin`, { start: 2 * MiB, end: 2 * MiB + 1 }),
			).arrayBuffer(),
		);
		expect([...range]).toEqual([2, 2]);
		for (const n of [1, 2, 3]) await store.put(`p/${n}`, "x");
		expect((await collect(store.objects("p/", { pageSize: 2 }))).map((o) => o.key)).toEqual([
			"p/1",
			"p/2",
			"p/3",
		]);
		expect(await store.getStream("p/none")).toBeNull();
	});

	it("copy replaces the Content-Type when asked", async () => {
		await store.put(`c/${run}`, "x", "text/html");
		await store.copy(`c/${run}`, `c/${run}-copy`, { contentType: "text/plain" });
		expect((await store.stat(`c/${run}-copy`))?.contentType).toBe("text/plain");
	});

	it("resumable uploads finish with the last chunk and pass finalize", async () => {
		const key = `u/${run}.png`;
		const upload = await store.createMultipartUpload(quarantineKey(key), {
			contentType: "image/png",
		});
		expect(upload.protocol).toBe("gcs-resumable");
		const url = await store.partUrl(quarantineKey(key), upload.uploadId, 1);
		const res = await fetch(url, {
			method: "PUT",
			body: PNG,
			headers: { "Content-Range": `bytes 0-${PNG.byteLength - 1}/${PNG.byteLength}` },
		});
		expect(res.ok).toBe(true);
		await store.completeMultipartUpload(quarantineKey(key), upload.uploadId, []);
		expect(await finalizeUpload(store, key, policy, { declaredType: "image/png" })).toMatchObject({
			ok: true,
		});
		expect(await store.get(key)).toEqual(PNG);
		await expect(
			store.completeMultipartUpload(`u/${run}-never.png`, upload.uploadId, []),
		).rejects.toThrow(/not complete/);
	});
});
