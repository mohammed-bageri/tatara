import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../../commands/upgrade.ts";
import { loadProject, type Project } from "../../project/config.ts";
import { hashContent } from "../../project/hashes.ts";
import { httpHardening } from "./http-hardening.ts";

const SCHEMA = "src/modules/users/db/auth.schema.ts";
const ORGS = "src/modules/users/db/organization.schema.ts";
const HTTP = "src/apps/http.ts";
const OLD: Record<string, string> = {
	[SCHEMA]: "export const accounts = {};\n",
	[ORGS]: "export const members = {};\n",
	[HTTP]: "export const old = 1;\n",
};

function app(
	overrides: Record<string, string> = {},
	generated: Record<string, string> = {},
): Project {
	const root = mkdtempSync(join(tmpdir(), "tatara-http-hardening-"));
	const files: Record<string, string> = {
		...OLD,
		"package.json": JSON.stringify({ name: "app", dependencies: {}, devDependencies: {} }),
		"tatara.json": JSON.stringify({
			version: "0.24.0",
			name: "app",
			orm: "drizzle",
			database: "postgres",
			auth: "better-auth",
			authMethods: ["password", "orgs"],
			addons: ["cache"],
			packageManager: "pnpm",
			generated: {
				cli: "0.24.0",
				files: Object.fromEntries(
					Object.entries({ ...OLD, ...generated }).map(([p, t]) => [p, hashContent(t)]),
				),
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
		codemods: [httpHardening],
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

describe("0.25.0 http-hardening codemod", () => {
	it("regenerates unchanged files, adds redact and idempotency, and asks for the migration", async () => {
		const project = app();
		const report = await run(project);
		expect(read(project, SCHEMA)).toContain('uniqueIndex("accounts_provider_account")');
		expect(read(project, ORGS)).toContain('uniqueIndex("members_org_user")');
		expect(read(project, HTTP)).toContain("requireOriginSecret({ secret: env.ORIGIN_SECRET })");
		expect(read(project, "src/core/http/redact.ts")).toContain("/api/auth/reset-password/:token");
		expect(read(project, "src/core/http/idempotency.ts")).toContain("idempotency({");
		expect(report.notes.join("\n")).toContain("tatara db generate --name auth-unique");
	});

	it("keeps customised files and says what to add", async () => {
		const project = app({ [SCHEMA]: "// mine\n", [HTTP]: "// mine\n" });
		const report = await run(project);
		expect(read(project, SCHEMA)).toBe("// mine\n");
		expect(read(project, HTTP)).toBe("// mine\n");
		const notes = report.notes.join("\n");
		expect(notes).toContain(`${SCHEMA} is customised`);
		expect(notes).toContain(`${HTTP} is customised`);
		expect(notes).toContain("DELETE FROM members");
	});

	it("keeps an unchanged rate-limit.ts while a customised http.ts has no trustProxy", async () => {
		const RATE = "src/core/http/rate-limit.ts";
		const oldRate = "export const limitRequests = () => 'trustedHops';\n";
		const project = app({ [HTTP]: "// mine\n", [RATE]: oldRate }, { [RATE]: oldRate });
		const report = await run(project);
		expect(read(project, RATE)).toBe(oldRate);
		expect(report.notes.join("\n")).toContain(`${RATE} was kept because ${HTTP}`);

		const trusting = app(
			{ [HTTP]: "createApp({ trustProxy: {} });\n", [RATE]: oldRate },
			{ [RATE]: oldRate },
		);
		await run(trusting);
		expect(read(trusting, RATE)).toContain("clientIp(c)");
	});

	it("is idempotent", async () => {
		const project = app();
		await run(project);
		const again = await run(
			app(Object.fromEntries([SCHEMA, ORGS, HTTP].map((p) => [p, read(project, p)]))),
		);
		expect(again.notes.join("\n")).not.toContain(`${SCHEMA} is customised`);
	});
});
