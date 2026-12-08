import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderApp, writeFiles } from "../engine/generate.ts";
import { validateOptions } from "../engine/resolve.ts";
import type { AppOptions } from "../features/types.ts";
import { loadProject, type Project } from "../project/config.ts";
import { hashContent } from "../project/hashes.ts";
import { addAddons } from "./add.ts";
import { removeAddons, withoutContributions, withoutEnvSchema } from "./remove.ts";

const OPTIONS: AppOptions = {
	name: "app",
	orm: "drizzle",
	database: "postgres",
	auth: "better-auth",
	authMethods: ["password"],
	addons: [],
	packageManager: "pnpm",
};

async function app(addons: AppOptions["addons"], edit: (root: string) => void = () => {}) {
	const root = mkdtempSync(join(tmpdir(), "tatara-remove-"));
	const files = await renderApp(validateOptions({ ...OPTIONS, addons }));
	await writeFiles(root, files, { env: "PORT=3000\n" });
	const config = JSON.parse(files.get("tatara.json") as string);
	config.generated = {
		cli: config.version,
		files: Object.fromEntries(
			[...files].filter(([p]) => p !== "tatara.json").map(([p, t]) => [p, hashContent(t)]),
		),
	};
	writeFileSync(join(root, "tatara.json"), JSON.stringify(config));
	edit(root);
	return loadProject(root);
}

const recorded = (project: Project) => ({
	isUnchanged: async (p: string, c: string) =>
		project.config.generated?.files[p] === hashContent(c),
});
const quiet = (project: Project) => ({
	baseline: recorded(project),
	runInstall: async () => {},
	runSync: async () => {},
	formatFile: async () => {},
});
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");

describe("tatara remove", () => {
	it("removes an add-on's files, contributions, packages, env, services and tatara.json entry", async () => {
		const project = await app(["storage", "i18n"], (root) =>
			writeFileSync(join(root, ".env"), "PORT=3000\nSTORAGE_DRIVER=local\n"),
		);
		const report = await removeAddons(project, ["storage"], quiet(project));
		expect(report.removed).toEqual(["storage"]);
		expect(report.deleted).toContain("src/core/storage/index.ts");
		expect(existsSync(join(project.root, "src/core/storage"))).toBe(false);
		expect(report.written).toEqual(expect.arrayContaining(["Dockerfile", ".gitignore"]));
		expect(read(project.root, "Dockerfile")).not.toContain(".storage");
		expect(report.services).toEqual(["storage"]);
		expect(read(project.root, "compose.yaml")).not.toMatch(/^ {2}storage:/m);
		expect(read(project.root, "compose.yaml")).toMatch(/^ {2}postgres:/m);
		const pkg = JSON.parse(read(project.root, "package.json"));
		expect(pkg.dependencies["@tatara/storage"]).toBeUndefined();
		expect(pkg.dependencies["@tatara/i18n"]).toBeDefined();
		expect(report.packages).toContain("@tatara/storage");
		expect(read(project.root, ".env.example")).not.toContain("STORAGE_DRIVER");
		expect(read(project.root, "src/core/config/env.ts")).not.toContain("STORAGE_DRIVER");
		expect(read(project.root, ".env")).toBe("PORT=3000\n");
		const config = JSON.parse(read(project.root, "tatara.json"));
		expect(config.addons).toEqual(["i18n"]);
		expect(config.generated.files["src/core/storage/index.ts"]).toBeUndefined();
		expect(config.generated.files.Dockerfile).toBe(hashContent(read(project.root, "Dockerfile")));
	});

	it("undoes tatara add: the app's files are as before", async () => {
		const project = await app([]);
		const files = await renderApp({ ...OPTIONS, addons: [] });
		await addAddons(project, ["jobs"], quiet(project));
		const added = loadProject(project.root);
		const report = await removeAddons(added, ["jobs", "cache"], quiet(added));
		expect(report.manual).toEqual([]);
		for (const [path, text] of files) {
			// install-script approvals are kept on purpose
			if (["tatara.json", "package.json", "pnpm-workspace.yaml"].includes(path)) continue;
			expect(read(project.root, path), path).toBe(text);
		}
		expect(JSON.parse(read(project.root, "package.json"))).toEqual(
			JSON.parse(files.get("package.json") as string),
		);
		expect(existsSync(join(project.root, "src/apps/worker"))).toBe(false);
		expect(JSON.parse(read(project.root, "tatara.json")).addons).toEqual([]);
	});

	it("refuses while another add-on needs it, and names the app doesn't have", async () => {
		const project = await app(["notifications"]);
		await expect(removeAddons(project, ["jobs"], quiet(project))).rejects.toThrow(
			/notifications needs jobs/,
		);
		await expect(removeAddons(project, ["cache"], quiet(project))).rejects.toThrow(
			/notifications, jobs need cache/,
		);
		await expect(removeAddons(project, ["storage"], quiet(project))).rejects.toThrow(
			/doesn't have storage/,
		);
		await expect(removeAddons(project, ["postgres"], quiet(project))).rejects.toThrow(
			/not an add-on/,
		);
		await expect(
			removeAddons(project, ["notifications", "jobs", "cache"], quiet(project)),
		).resolves.toBeDefined();
	});

	it("keeps files the app changed: its own add-on files to remove by hand, shared ones edited", async () => {
		const project = await app(["i18n"], (root) => {
			writeFileSync(
				join(root, "src/core/i18n/index.ts"),
				`${read(root, "src/core/i18n/index.ts")}// mine\n`,
			);
			writeFileSync(join(root, "src/apps/http.ts"), `// mine\n${read(root, "src/apps/http.ts")}`);
		});
		const report = await removeAddons(project, ["i18n"], quiet(project));
		expect(report.manual).toContain("src/core/i18n/index.ts");
		expect(read(project.root, "src/core/i18n/index.ts")).toContain("// mine");
		expect(report.edited).toContain("src/apps/http.ts");
		const http = read(project.root, "src/apps/http.ts");
		expect(http.startsWith("// mine\n")).toBe(true);
		expect(http).not.toContain("i18n");
		expect(report.deleted).toContain("src/locales/en.json");
	});

	it("edits a compose file and env files the app changed", async () => {
		const project = await app(["storage"], (root) => {
			writeFileSync(
				join(root, "compose.yaml"),
				`${read(root, "compose.yaml")}  # mine\n`.replace(
					"services:\n",
					"services:\n  mine:\n    image: busybox\n",
				),
			);
			writeFileSync(join(root, ".env.example"), `${read(root, ".env.example")}MINE=1\n`);
		});
		const report = await removeAddons(project, ["storage"], quiet(project));
		expect(report.edited).toEqual(expect.arrayContaining(["compose.yaml", ".env.example"]));
		const compose = read(project.root, "compose.yaml");
		expect(compose).toContain("  mine:\n    image: busybox");
		expect(compose).not.toMatch(/^ {2}storage(-data)?:/m);
		const example = read(project.root, ".env.example");
		expect(example).toContain("MINE=1");
		expect(example).not.toContain("STORAGE_");
	});

	it("--dry-run reports and writes nothing", async () => {
		const project = await app(["storage"]);
		const before = read(project.root, "compose.yaml");
		const report = await removeAddons(project, ["storage"], { ...quiet(project), dryRun: true });
		expect(report.deleted).toContain("src/core/storage/index.ts");
		expect(report.services).toEqual(["storage"]);
		expect(existsSync(join(project.root, "src/core/storage/index.ts"))).toBe(true);
		expect(read(project.root, "compose.yaml")).toBe(before);
		expect(JSON.parse(read(project.root, "tatara.json")).addons).toEqual(["storage"]);
	});
});

describe("withoutContributions", () => {
	it("takes out removed blocks found once, and gives up when a block is ambiguous", () => {
		const old = "import a;\nimport b;\n\nuse(a);\nuse(b);\n";
		const now = "import a;\n\nuse(a);\n";
		expect(withoutContributions("// x\nimport a;\nimport b;\n\nuse(a);\nuse(b);\n", old, now)).toBe(
			"// x\nimport a;\n\nuse(a);\n",
		);
		// moved lines are removed one by one when each is unique
		expect(withoutContributions("import b;\nimport a;\nuse(b);\nuse(a);\n", old, now)).toBe(
			"import a;\nuse(a);\n",
		);
		expect(withoutContributions("x\n}\n}\n", "x\n}\n", "x\n")).toBeUndefined();
		// the new render adds lines: not a plain removal
		expect(withoutContributions("a\n", "a\n", "a\nb\n")).toBeUndefined();
	});

	it("drops env schema entries, also when Biome wrapped them", () => {
		const text = [
			"export const env = createEnv({",
			"\tserver: {",
			"\t\tPORT: z.coerce.number(),",
			"\t\tSTORAGE_DRIVER: z",
			'\t\t\t.enum(["local", "s3"])',
			'\t\t\t.default("local"),',
			"\t\tLOG_LEVEL: z.string(),",
			"\t},",
			"\truntimeEnv: process.env,",
			"});",
		].join("\n");
		expect(withoutEnvSchema(text, new Set(["STORAGE_DRIVER", "LOG_LEVEL"]))).toBe(
			[
				"export const env = createEnv({",
				"\tserver: {",
				"\t\tPORT: z.coerce.number(),",
				"\t},",
				"\truntimeEnv: process.env,",
				"});",
			].join("\n"),
		);
	});
});
