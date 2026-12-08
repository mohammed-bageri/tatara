import { versionOf } from "../../paths.ts";
import type { Codemod } from "../codemods.ts";

/** Generated files that change; regenerated only when the app never changed them. */
const CHANGED: Record<string, string> = {
	"src/core/storage/index.ts":
		'STORAGE_DRIVER may be gcs: `gcsStorage({ client: await gcsClient({...}), bucket: env.GCS_BUCKET })` from "@tatara/storage/gcs" (see a new app\'s index.ts)',
	"src/core/config/env.ts":
		"STORAGE_DRIVER takes \"gcs\"; S3_BUCKET loses its default; add GCS_BUCKET, GCS_PROJECT_ID, GCS_KEY_FILE, GCS_CREDENTIALS and the createFinalSchema check that requires the chosen driver's bucket (see a new app's env.ts)",
	".env.example": "add GCS_BUCKET, GCS_PROJECT_ID, GCS_KEY_FILE and GCS_CREDENTIALS",
};

/** Files this release adds; written when the app has none at that path. */
const ADDED = ["tests/tatara/storage-env.test.ts"];

/** Storage gains a gcs driver, per-driver bucket checks, direct uploads and streaming. */
export const storageUploads: Codemod = {
	version: "0.25.0",
	id: "storage-uploads",
	description:
		"Storage: STORAGE_DRIVER=gcs, required buckets per driver, direct uploads and streaming",
	async run(ctx) {
		if (!(ctx.project.config.addons as string[]).includes("storage")) return;
		await ctx.addDependency("@tatara/storage", versionOf("@tatara/storage"));
		await ctx.addDependency("@aws-sdk/s3-presigned-post", versionOf("@aws-sdk/s3-presigned-post"));
		const manual: string[] = [
			"S3_BUCKET no longer defaults to the app name: set it wherever STORAGE_DRIVER=s3 (production included)",
		];
		for (const path of ADDED) {
			const next = await ctx.renderCurrent(path);
			if (next === undefined) continue;
			if ((await ctx.read(path).catch(() => undefined)) === undefined) await ctx.write(path, next);
		}
		for (const [path, what] of Object.entries(CHANGED)) {
			const text = await ctx.read(path).catch(() => undefined);
			if (text === undefined || text === (await ctx.renderCurrent(path))) continue;
			if (await ctx.baseline.isUnchanged(path, text)) await ctx.regenerate(path);
			else manual.push(`${path} is customised and was kept: ${what}`);
		}
		manual.push(
			`to use STORAGE_DRIVER=gcs, install @google-cloud/storage@${versionOf("@google-cloud/storage")} and set GCS_BUCKET`,
		);
		ctx.report.notes.push(`Storage, by hand:\n${manual.map((m) => `  - ${m}`).join("\n")}`);
	},
};
