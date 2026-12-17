import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../../commands/upgrade.ts";
import { loadProject, type Project } from "../../project/config.ts";
import { hashContent } from "../../project/hashes.ts";
import { createContext } from "../context.ts";
import { honoAtHome } from "./hono-at-home.ts";

const OLD: Record<string, string> = {
	"src/apps/http.ts": "export const old = 1;\n",
	"src/apps/api/app.ts": "export const app = 1;\n",
	"src/apps/admin/app.ts": "export const app = 2;\n",
	"src/core/config/env.ts": "export const env = {};\n",
	"src/core/logging/logger.ts": "export const logger = {};\n",
	"AGENTS.md": "# app\n",
};

function app(overrides: Record<string, string> = {}): Project {
	const root = mkdtempSync(join(tmpdir(), "tatara-hono-at-home-"));
	const files: Record<string, string> = {
		...OLD,
		"package.json": JSON.stringify({ name: "app", dependencies: {}, devDependencies: {} }),
		"tatara.json": JSON.stringify({
			version: "0.25.0",
			name: "app",
			orm: "drizzle",
			database: "postgres",
			auth: "better-auth",
			authMethods: ["password"],
			addons: ["entitlements", "cache", "admin"],
			packageManager: "pnpm",
			generated: {
				cli: "0.25.0",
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
		cliVersion: "0.26.0",
		codemods: [honoAtHome],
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

describe("0.26.0 hono-at-home codemod", () => {
	it("regenerates unchanged files with the Hono CLI wiring and adds @hono/cli", async () => {
		const project = app();
		await run(project);
		expect(read(project, "src/apps/api/app.ts")).toContain("export default app;");
		expect(read(project, "src/apps/admin/app.ts")).toContain("export default app;");
		expect(read(project, "src/apps/http.ts")).toContain("mountRoutes(app, name, API_PREFIX);");
		expect(read(project, "src/core/config/env.ts")).toContain("process.loadEnvFile");
		expect(read(project, "src/core/logging/logger.ts")).toContain("loggerDestination");
		expect(read(project, "AGENTS.md")).toContain("## Hono CLI");
		const pkg = JSON.parse(read(project, "package.json")) as {
			devDependencies: Record<string, string>;
		};
		expect(pkg.devDependencies["@hono/cli"]).toBeDefined();
	});

	it("leaves a customised http.ts alone and says what to add", async () => {
		const project = app({ "src/apps/http.ts": "export const mine = 1;\n" });
		const report = await run(project);
		expect(read(project, "src/apps/http.ts")).toBe("export const mine = 1;\n");
		expect(report.notes.join("\n")).toContain("src/apps/http.ts");
		expect(report.notes.join("\n")).toContain("mountRoutes");
	});

	it("changes nothing on a second run", async () => {
		const project = app();
		await run(project);
		const files = [...Object.keys(OLD), "package.json"];
		const before = files.map((f) => read(project, f));
		await honoAtHome.run(
			// the second pass sees the regenerated files as unchanged
			createContext(project, {
				async isUnchanged() {
					return true;
				},
			}),
		);
		expect(files.map((f) => read(project, f))).toEqual(before);
	});

	it("allows esbuild's install script in pnpm-workspace.yaml, keeping the app's own choices", async () => {
		const project = app({
			"pnpm-workspace.yaml": 'allowBuilds:\n  "msgpackr-extract": false\n',
		});
		await run(project);
		const workspace = read(project, "pnpm-workspace.yaml");
		expect(workspace).toContain('  "esbuild": true');
		expect(workspace).toContain('  "msgpackr-extract": false');
	});
});
