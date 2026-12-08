import { afterEach, describe, expect, it, vi } from "vitest";

const saved = { ...process.env };

async function loadEnv(vars: Record<string, string | undefined>) {
	vi.resetModules();
	process.env = { ...saved, ...vars } as NodeJS.ProcessEnv;
	return (await import("#core/config/env")).env;
}

afterEach(() => {
	process.env = { ...saved };
	vi.resetModules();
});

describe("storage env", () => {
	it("needs the bucket of the chosen driver, and only that one", async () => {
		await expect(loadEnv({ STORAGE_DRIVER: "s3", S3_BUCKET: undefined })).rejects.toThrow();
		await expect(loadEnv({ STORAGE_DRIVER: "gcs", GCS_BUCKET: undefined })).rejects.toThrow();
		expect((await loadEnv({ STORAGE_DRIVER: "gcs", GCS_BUCKET: "files", S3_BUCKET: undefined })).GCS_BUCKET).toBe("files");
		expect((await loadEnv({ STORAGE_DRIVER: "local", S3_BUCKET: undefined, GCS_BUCKET: undefined })).STORAGE_DRIVER).toBe("local");
	});
});
