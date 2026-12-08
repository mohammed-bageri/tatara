import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../commands/upgrade.ts";
import { renderApp, writeFiles } from "../engine/generate.ts";
import type { AppOptions } from "../features/types.ts";
import { loadProject, type ProjectConfig } from "../project/config.ts";
import { hashFiles } from "../project/hashes.ts";
import { createBaseline, releaseBaseline, renderTarget } from "./baseline.ts";
import { httpLimits } from "./codemods/http-limits.ts";

const options: AppOptions = {
	name: "app",
	orm: "none",
	database: "none",
	auth: "none",
	authMethods: [],
	addons: [],
	packageManager: "pnpm",
};

/** Stands in for `npx @tatara/cli@<version> new`: this CLI's own render, written to disk. */
async function render(_version: string, config: ProjectConfig): Promise<string> {
	const dir = renderTarget(mkdtempSync(join(tmpdir(), "tatara-render-")), config);
	await writeFiles(dir, await renderApp(options));
	return dir;
}

/** An app as an old tatara left it: files on disk, but only src/core and src/apps recorded. */
async function oldApp(extra: Record<string, string> = {}) {
	const root = join(mkdtempSync(join(tmpdir(), "tatara-old-app-")), "app");
	const files = await renderApp(options);
	await writeFiles(root, files);
	for (const [path, text] of Object.entries(extra)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	const config = JSON.parse(readFileSync(join(root, "tatara.json"), "utf8")) as ProjectConfig;
	const recorded = await hashFiles(
		root,
		[...files.keys()].filter((p) => p.startsWith("src/core/") || p.startsWith("src/apps/")),
	);
	config.version = "0.10.0";
	config.generated = { cli: "0.10.0", files: recorded };
	writeFileSync(join(root, "tatara.json"), JSON.stringify(config));
	return loadProject(root);
}

const realBaseline = (project: ReturnType<typeof loadProject>, cacheDir: string) =>
	createBaseline(project, {
		releasedVersions: async () => ["0.9.0", "0.10.0", "0.11.0"],
		releaseBaseline: (version, config) => releaseBaseline(version, config, { render, cacheDir }),
		cliVersion: "0.11.0",
	});

describe("release baseline (rendered, hashed, cached)", () => {
	it("knows the generated env templates, but not the app's own module files", async () => {
		const project = await oldApp({ "src/modules/mine/services/mine.ts": "export const x = 1;\n" });
		const baseline = realBaseline(project, mkdtempSync(join(tmpdir(), "tatara-cache-")));
		const read = (p: string) => readFileSync(join(project.root, p), "utf8");
		expect(project.config.generated?.files[".env.example"]).toBeUndefined();
		expect(await baseline.isUnchanged(".env.example", read(".env.example"))).toBe(true);
		expect(await baseline.isUnchanged(".env.test", read(".env.test"))).toBe(true);
		expect(await baseline.isUnchanged(".env.example", `${read(".env.example")}EXTRA=1\n`)).toBe(
			false,
		);
		expect(
			await baseline.isUnchanged(
				"src/modules/mine/services/mine.ts",
				read("src/modules/mine/services/mine.ts"),
			),
		).toBe(false);
		expect(baseline.problems?.()).toEqual([]);
	});

	it("lets a codemod regenerate an unchanged .env.example instead of calling it customised", async () => {
		const project = await oldApp();
		const report = await upgrade(project, {
			cliVersion: "0.11.0",
			codemods: [httpLimits],
			baseline: realBaseline(project, mkdtempSync(join(tmpdir(), "tatara-cache-"))),
			runSync: async () => {},
			runInstall: async () => {},
			formatFile: async () => {},
		});
		expect(report.notes.join("\n")).not.toContain(".env.example");
		expect(report.regenerated).toEqual(
			expect.arrayContaining([".env.example", ".env.test", "src/apps/http.ts"]),
		);
		const after = loadProject(project.root).config.generated?.files ?? {};
		expect(after[".env.example"]).toBeDefined();
	});
});
