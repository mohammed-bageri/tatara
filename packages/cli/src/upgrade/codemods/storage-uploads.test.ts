import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../../commands/upgrade.ts";
import { loadProject, type Project } from "../../project/config.ts";
import { hashContent } from "../../project/hashes.ts";
import { storageUploads } from "./storage-uploads.ts";

const INDEX = "src/core/storage/index.ts";
const ENV = "src/core/config/env.ts";
const OLD: Record<string, string> = {
	[INDEX]: "export const storage = s3Storage({ client: s3, bucket: env.S3_BUCKET });\n",
	[ENV]: 'export const env = { STORAGE_DRIVER: z.enum(["local", "s3"]) };\n',
};

function app(overrides: Record<string, string> = {}, addons = ["storage"]): Project {
	const root = mkdtempSync(join(tmpdir(), "tatara-storage-uploads-"));
	const files: Record<string, string> = {
		...OLD,
		"package.json": JSON.stringify({
			name: "app",
			dependencies: { "@tatara/storage": "^0.3.0" },
			devDependencies: {},
		}),
		"tatara.json": JSON.stringify({
			version: "0.24.0",
			name: "app",
			orm: "drizzle",
			database: "postgres",
			auth: "better-auth",
			authMethods: ["password"],
			addons,
			packageManager: "pnpm",
			generated: {
				cli: "0.24.0",
				files: Object.fromEntries(Object.entries(OLD).map(([p, t]) => [p, hashContent(t)])),
			},
		}),
		...overrides,
	};
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return loadProject(root);
}

const run = (project: Project) =>
	upgrade(project, {
		cliVersion: "0.25.0",
		codemods: [storageUploads],
		baseline: {
			async isUnchanged(path, content) {
				return project.config.generated?.files[path] === hashContent(content);
			},
		},
		runSync: async () => {},
		runInstall: async () => {},
		formatFile: async () => {},
	});
const read = (project: Project, path: string) => readFileSync(join(project.root, path), "utf8");

describe("0.25.0 storage-uploads codemod", () => {
	it("regenerates unchanged storage and env files and adds the presigned-post SDK", async () => {
		const project = app();
		const report = await run(project);
		expect(read(project, INDEX)).toContain('await import("@tatara/storage/gcs")');
		expect(read(project, ENV)).toContain('z.enum(["local", "s3", "gcs"])');
		expect(read(project, ENV)).toContain("GCS_BUCKET is required when STORAGE_DRIVER is gcs");
		const pkg = JSON.parse(read(project, "package.json"));
		expect(pkg.dependencies["@aws-sdk/s3-presigned-post"]).toBeDefined();
		expect(pkg.dependencies["@google-cloud/storage"]).toBeUndefined();
		const notes = report.notes.join("\n");
		expect(notes).toContain("S3_BUCKET no longer defaults");
		expect(notes).not.toContain("customised");
	});

	it("keeps a customised storage index and says what to change", async () => {
		const mine = "// our own drivers\n";
		const project = app({ [INDEX]: mine });
		const report = await run(project);
		expect(read(project, INDEX)).toBe(mine);
		expect(read(project, ENV)).toContain("GCS_BUCKET");
		expect(report.notes.join("\n")).toContain(`${INDEX} is customised and was kept`);
	});

	it("leaves apps without storage alone", async () => {
		const project = app({}, ["email"]);
		const report = await run(project);
		expect(read(project, INDEX)).toBe(OLD[INDEX]);
		expect(report.notes).toEqual([]);
	});
});
