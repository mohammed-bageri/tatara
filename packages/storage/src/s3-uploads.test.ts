import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { s3Storage } from "./s3.ts";

const client = () =>
	new S3Client({ region: "us-east-1", credentials: { accessKeyId: "a", secretAccessKey: "b" } });
type Sent = { constructor: { name: string }; input: Record<string, unknown> };

function recording(reply: (cmd: Sent) => unknown = () => ({})) {
	const c = client();
	const sent: Sent[] = [];
	vi.spyOn(c, "send").mockImplementation((async (cmd: Sent) => {
		sent.push(cmd);
		return reply(cmd);
	}) as never);
	return { c, sent, names: () => sent.map((s) => s.constructor.name) };
}

async function* body(...sizes: number[]) {
	for (const n of sizes) yield new Uint8Array(n).fill(1);
}

const MiB = 1024 * 1024;

describe("s3Storage streaming", () => {
	it("puts a small stream in one request", async () => {
		const { c, names, sent } = recording();
		expect(
			await s3Storage({ client: c, bucket: "b" }).putStream("k", body(10, 20), {
				contentType: "text/plain",
			}),
		).toEqual({ size: 30 });
		expect(names()).toEqual(["PutObjectCommand"]);
		expect(sent[0]?.input).toMatchObject({ Key: "k", ContentType: "text/plain" });
	});

	it("uploads a large stream in parts and completes them in order", async () => {
		const { c, names, sent } = recording((cmd) =>
			cmd.constructor.name === "CreateMultipartUploadCommand"
				? { UploadId: "u1" }
				: { ETag: `"e${cmd.input.PartNumber}"` },
		);
		const store = s3Storage({ client: c, bucket: "b" });
		expect(
			await store.putStream("k", body(3 * MiB, 3 * MiB, 6 * MiB), { partSize: 5 * MiB }),
		).toEqual({ size: 12 * MiB });
		expect(names()).toEqual([
			"CreateMultipartUploadCommand",
			"UploadPartCommand",
			"UploadPartCommand",
			"UploadPartCommand",
			"CompleteMultipartUploadCommand",
		]);
		const sizes = sent
			.filter((s) => s.constructor.name === "UploadPartCommand")
			.map((s) => (s.input.Body as Uint8Array).byteLength);
		expect(sizes).toEqual([5 * MiB, 5 * MiB, 2 * MiB]);
		expect(sent.at(-1)?.input.MultipartUpload).toEqual({
			Parts: [
				{ PartNumber: 1, ETag: '"e1"' },
				{ PartNumber: 2, ETag: '"e2"' },
				{ PartNumber: 3, ETag: '"e3"' },
			],
		});
	});

	it("aborts the multipart upload when a part fails", async () => {
		const { c, names } = recording((cmd) => {
			if (cmd.constructor.name === "CreateMultipartUploadCommand") return { UploadId: "u1" };
			if (cmd.constructor.name === "UploadPartCommand" && cmd.input.PartNumber === 2)
				throw new Error("reset");
			return { ETag: "e" };
		});
		await expect(
			s3Storage({ client: c, bucket: "b" }).putStream("k", body(6 * MiB, 6 * MiB), {
				partSize: 5 * MiB,
			}),
		).rejects.toThrow("reset");
		expect(names().at(-1)).toBe("AbortMultipartUploadCommand");
	});

	it("refuses parts S3 would reject", async () => {
		await expect(
			s3Storage({ client: client(), bucket: "b" }).putStream("k", body(1), { partSize: 1024 }),
		).rejects.toThrow(/5 MiB/);
	});

	it("gets a byte range and stats, null when missing", async () => {
		const missing = Object.assign(new Error("NotFound"), {
			name: "NotFound",
			$metadata: { httpStatusCode: 404 },
		});
		const { c, sent } = recording((cmd) => {
			if (cmd.input.Key === "gone") throw missing;
			return cmd.constructor.name === "HeadObjectCommand"
				? { ContentLength: 5, ContentType: "image/png" }
				: { Body: { transformToWebStream: () => new Response("abc").body } };
		});
		const store = s3Storage({ client: c, bucket: "b" });
		expect(await new Response(await store.getStream("k", { start: 2, end: 4 })).text()).toBe("abc");
		expect(sent[0]?.input.Range).toBe("bytes=2-4");
		expect(await store.stat("k")).toEqual({ size: 5, contentType: "image/png" });
		expect(await store.stat("gone")).toBeNull();
		expect(await store.getStream("gone")).toBeNull();
	});

	it("pages with continuation tokens", async () => {
		const { c, sent } = recording((cmd) =>
			cmd.input.ContinuationToken
				? { Contents: [{ Key: "b" }] }
				: { Contents: [{ Key: "a" }], IsTruncated: true, NextContinuationToken: "t" },
		);
		const store = s3Storage({ client: c, bucket: "b" });
		expect(await store.listPage("p/", { limit: 1 })).toMatchObject({
			objects: [{ key: "a" }],
			cursor: "t",
		});
		expect(sent[0]?.input).toMatchObject({ Prefix: "p/", MaxKeys: 1 });
		const keys: string[] = [];
		for await (const o of store.objects("p/")) keys.push(o.key);
		expect(keys).toEqual(["a", "b"]);
	});
});

describe("s3Storage direct uploads", () => {
	it("signs a POST policy with the size range and type", async () => {
		const form = await s3Storage({ client: client(), bucket: "b" }).uploadForm("u/a.png", {
			contentType: "image/png",
			maxBytes: 1000,
			expiresInSeconds: 60,
		});
		expect(form.url).toContain("b");
		expect(form.fields).toMatchObject({ key: "u/a.png", "Content-Type": "image/png" });
		const policy = JSON.parse(Buffer.from(form.fields.Policy ?? "", "base64").toString());
		expect(policy.conditions).toEqual(
			expect.arrayContaining([
				["content-length-range", 1, 1000],
				["eq", "$Content-Type", "image/png"],
			]),
		);
		expect(form.expiresAt.getTime()).toBeGreaterThan(Date.now());
	});

	it("starts, signs parts of, completes and aborts a multipart upload", async () => {
		const { c, sent } = recording((cmd) =>
			cmd.constructor.name === "CreateMultipartUploadCommand" ? { UploadId: "u1" } : {},
		);
		const store = s3Storage({ client: c, bucket: "b" });
		expect(await store.createMultipartUpload("big.mp4", { contentType: "video/mp4" })).toEqual({
			protocol: "s3-multipart",
			key: "big.mp4",
			uploadId: "u1",
		});
		const url = new URL(
			await s3Storage({ client: client(), bucket: "b" }).partUrl("big.mp4", "u1", 2, {
				contentLength: 5,
			}),
		);
		expect(url.searchParams.get("partNumber")).toBe("2");
		expect(url.searchParams.get("uploadId")).toBe("u1");
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;host");
		await expect(store.partUrl("big.mp4", "u1", 0)).rejects.toThrow(/1 to 10000/);
		await store.completeMultipartUpload("big.mp4", "u1", [
			{ partNumber: 2, etag: "b" },
			{ partNumber: 1, etag: "a" },
		]);
		expect(sent.at(-1)?.input.MultipartUpload).toEqual({
			Parts: [
				{ PartNumber: 1, ETag: "a" },
				{ PartNumber: 2, ETag: "b" },
			],
		});
		await store.abortMultipartUpload("big.mp4", "u1");
		expect(sent.at(-1)?.constructor.name).toBe("AbortMultipartUploadCommand");
	});
});
