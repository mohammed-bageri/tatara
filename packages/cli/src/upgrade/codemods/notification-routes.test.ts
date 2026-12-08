import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../../commands/upgrade.ts";
import { loadProject, type Project } from "../../project/config.ts";
import { hashContent } from "../../project/hashes.ts";
import { notificationRoutesFactory } from "./notification-routes.ts";

const ROUTES = "src/modules/notifications/routes/notifications.routes.ts";
const PREFERENCES = "src/modules/notifications/services/preferences.ts";
const OLD = "// old routes: 179 lines of inbox routes\n";

function app(routes: string, extra: Record<string, string> = {}): Project {
	const root = mkdtempSync(join(tmpdir(), "tatara-notification-routes-"));
	const files: Record<string, string> = {
		[ROUTES]: routes,
		...extra,
		"package.json": JSON.stringify({ name: "app", dependencies: {}, devDependencies: {} }),
		"tatara.json": JSON.stringify({
			version: "0.24.0",
			name: "app",
			orm: "drizzle",
			database: "postgres",
			auth: "better-auth",
			authMethods: ["password", "orgs"],
			addons: ["jobs", "cache", "notifications"],
			packageManager: "pnpm",
			generated: { cli: "0.24.0", files: { [ROUTES]: hashContent(OLD) } },
		}),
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
		codemods: [notificationRoutesFactory],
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

describe("0.25.0 notification-routes codemod", () => {
	it("replaces untouched routes with the factory, without preferences the app doesn't have", async () => {
		const project = app(OLD);
		const report = await run(project);
		const routes = read(project, ROUTES);
		expect(routes).toContain("notificationRoutes<AppEnv>({");
		expect(routes).toContain("requireOrg(),");
		expect(routes).not.toContain("notificationPreferences");
		expect(report.notes.join("\n")).toContain("createNotificationPreferences");
	});

	it("wires preferences when the app has them", async () => {
		const project = app(OLD, { [PREFERENCES]: "export const notificationPreferences = {};\n" });
		await run(project);
		expect(read(project, ROUTES)).toContain("preferences: notificationPreferences,");
	});

	it("leaves customised routes alone and says what to change", async () => {
		const project = app("// mine\n");
		const report = await run(project);
		expect(read(project, ROUTES)).toBe("// mine\n");
		expect(report.notes.join("\n")).toContain("notificationRoutes<AppEnv>");
	});
});
