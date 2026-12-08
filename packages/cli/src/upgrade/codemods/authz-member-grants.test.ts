import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../../commands/upgrade.ts";
import { loadProject } from "../../project/config.ts";
import { addMemberGrants, authzMemberGrants } from "./authz-member-grants.ts";

const STAFF = `export default definePermissions({
	resources: {},
	roleGrants: {
		platform_admin: [
			["role", "read"],
			["member", "update"],
			["audit_log", "read"],
		],
		viewer: [["member", "read"]],
	},
});
`;

describe("authz-member-grants", () => {
	it("adds assign-roles and grant after member:update, on its own line", () => {
		expect(addMemberGrants(STAFF)).toContain(
			'\t\t\t["member", "update"],\n\t\t\t["member", "assign-roles"],\n\t\t\t["member", "grant"],\n\t\t\t["audit_log", "read"],',
		);
	});

	it("handles inline arrays and adds only what is missing", () => {
		expect(addMemberGrants(`a: [["member", "update"], ["member", "grant"]]`)).toBe(
			`a: [["member", "update"], ["member", "assign-roles"], ["member", "grant"]]`,
		);
		expect(addMemberGrants(`a: [['member', 'update']]`)).toBe(
			`a: [['member', 'update'], ['member', 'assign-roles'], ['member', 'grant']]`,
		);
	});

	it("changes nothing the second time, or without member:update", () => {
		const once = addMemberGrants(STAFF);
		expect(addMemberGrants(once)).toBe(once);
		expect(addMemberGrants('viewer: [["member", "read"]]')).toBe('viewer: [["member", "read"]]');
	});

	it("rewrites the app's permission files", async () => {
		const root = mkdtempSync(join(tmpdir(), "tatara-member-grants-"));
		const path = "src/modules/staff/permissions/staff.permissions.ts";
		const files: Record<string, string> = {
			"tatara.json": JSON.stringify({
				version: "0.24.0",
				name: "app",
				orm: "drizzle",
				database: "postgres",
				auth: "better-auth",
				authMethods: ["password", "orgs"],
				addons: ["authz"],
				packageManager: "pnpm",
			}),
			"package.json": JSON.stringify({ name: "app", dependencies: {}, devDependencies: {} }),
			[path]: STAFF,
		};
		for (const [p, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, p)), { recursive: true });
			writeFileSync(join(root, p), text);
		}
		const report = await upgrade(loadProject(root), {
			cliVersion: "0.25.0",
			codemods: [authzMemberGrants],
			baseline: { isUnchanged: async () => false },
			runSync: async () => {},
			runInstall: async () => {},
			formatFile: async () => {},
		});
		expect(readFileSync(join(root, path), "utf8")).toContain('["member", "assign-roles"]');
		expect(report.notes.join("\n")).toContain(path);
	});
});
