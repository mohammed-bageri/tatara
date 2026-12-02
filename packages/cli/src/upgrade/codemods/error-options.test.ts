import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../../commands/upgrade.ts";
import { loadProject } from "../../project/config.ts";
import { errorOptions, rewriteErrors } from "./error-options.ts";
import { tablesInModules } from "./tables-in-modules.ts";

const AUTHZ = 'import { NotFoundError } from "@tatara/http";\nthrow new NotFoundError("Role");\n';

function movedApp() {
	const root = mkdtempSync(join(tmpdir(), "tatara-error-options-"));
	const files: Record<string, string> = {
		"tatara.json": JSON.stringify({
			version: "0.19.0",
			name: "app",
			orm: "none",
			database: "none",
			auth: "none",
			authMethods: [],
			addons: [],
			packageManager: "pnpm",
		}),
		"package.json": JSON.stringify({ name: "app", dependencies: {}, devDependencies: {} }),
		"src/core/authz/index.ts": AUTHZ,
	};
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return loadProject(root);
}

const runMoved = (dryRun: boolean) => {
	const project = movedApp();
	return upgrade(project, {
		cliVersion: "0.21.0",
		dryRun,
		codemods: [tablesInModules, errorOptions],
		baseline: { isUnchanged: async () => false },
		runSync: async () => {},
		runInstall: async () => {},
		formatFile: async () => {},
	}).then((report) => ({ project, report }));
};

describe("error-options", () => {
	it("rewrites a file an earlier codemod moved, in a dry run too", async () => {
		const dry = await runMoved(true);
		expect(dry.report.written).toContain("src/modules/authz/services/authz.ts");
		expect(readFileSync(join(dry.project.root, "src/core/authz/index.ts"), "utf8")).toBe(AUTHZ);

		const { project } = await runMoved(false);
		expect(
			readFileSync(join(project.root, "src/modules/authz/services/authz.ts"), "utf8"),
		).toContain('NotFoundError("Role not found")');
	});

	it("turns NotFoundError's resource into its message", () => {
		expect(rewriteErrors('throw new NotFoundError("Job");')).toBe(
			'throw new NotFoundError("Job not found");',
		);
		expect(rewriteErrors("throw new NotFoundError(`Job ${id}`);")).toBe(
			"throw new NotFoundError(`Job ${id} not found`);",
		);
		expect(rewriteErrors("throw new NotFoundError(label(x, y));")).toBe(
			"throw new NotFoundError(`${label(x, y)} not found`);",
		);
		expect(rewriteErrors("throw new NotFoundError();")).toBe("throw new NotFoundError();");
	});

	it("moves details and codes into the options", () => {
		expect(rewriteErrors('new ConflictError("Taken", { field: "a, b" })')).toBe(
			'new ConflictError("Taken", { details: { field: "a, b" } })',
		);
		expect(rewriteErrors('new ConflictError("Taken")')).toBe('new ConflictError("Taken")');
		expect(rewriteErrors('new ServiceUnavailableError("Down", "QUEUE_DOWN")')).toBe(
			'new ServiceUnavailableError("Down", { code: "QUEUE_DOWN" })',
		);
	});

	it("changes nothing the second time", () => {
		const once = rewriteErrors(
			'new NotFoundError("Job"); new ConflictError("T", d); new ServiceUnavailableError("D", "C");',
		);
		expect(rewriteErrors(once)).toBe(once);
	});

	it("rewrites every call in a file", () => {
		expect(rewriteErrors('a(new NotFoundError("A")); b(new NotFoundError("B"));')).toBe(
			'a(new NotFoundError("A not found")); b(new NotFoundError("B not found"));',
		);
	});
});
