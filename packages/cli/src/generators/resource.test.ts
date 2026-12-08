import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { newApp } from "../commands/new.ts";
import { loadProject } from "../project/config.ts";
import { generate } from "./index.ts";

async function app(orm: "drizzle" | "prisma", authMethods: string, addons: string) {
	const root = await newApp(join(mkdtempSync(join(tmpdir(), "tatara-resource-")), "app"), {
		yes: true,
		install: false,
		git: false,
		orm,
		db: "postgres",
		auth: "better-auth",
		authMethods,
		addons,
		pm: "pnpm",
	});
	const read = (rel: string) => readFileSync(join(root, rel), "utf8");
	return {
		root,
		schema: () =>
			orm === "drizzle"
				? read("src/modules/projects/db/project.schema.ts")
				: read("prisma/models/project.prisma"),
		service: () => read("src/modules/projects/services/project.service.ts"),
		routes: () => read("src/modules/projects/routes/project.routes.ts"),
		test: () => read("src/modules/projects/tests/project.routes.test.ts"),
	};
}

describe("resource generator with organizations", () => {
	for (const orm of ["drizzle", "prisma"] as const) {
		for (const addons of ["authz", ""]) {
			it(`scopes every query to the caller's org (${orm}${addons ? ", authz" : ""})`, async () => {
				const made = await app(orm, "password,orgs", addons);
				expect(made.schema()).toMatch(/orgId/);
				const service = made.service();
				// every exported function takes the org first
				for (const fn of service.matchAll(/export async function (\w+)\(\s*([^)]*)/g)) {
					expect(fn[2], fn[1]).toMatch(/^orgId: string/);
				}
				expect(service.match(/orgId/g)?.length ?? 0).toBeGreaterThan(8);
				const routes = made.routes();
				expect(routes).toMatch(/requireOrg\(\)/);
				expect(routes.match(/orgOf\(c\)/g)?.length).toBe(5);
				expect(made.test()).toMatch(/from another org/);
			});
		}
	}

	it("leaves resources unscoped without organizations", async () => {
		const made = await app("drizzle", "password", "authz");
		expect(made.schema()).not.toMatch(/orgId/);
		expect(made.service()).not.toMatch(/orgId/);
		expect(made.routes()).not.toMatch(/orgOf/);
	});

	it("reads 'an' before a vowel in route summaries", async () => {
		const made = await app("drizzle", "password,orgs", "authz");
		await generate(loadProject(made.root), {
			kind: "resource",
			name: "invoice",
			module: "billing",
			skipPostProcess: true,
		});
		const routes = readFileSync(
			join(made.root, "src/modules/billing/routes/invoice.routes.ts"),
			"utf8",
		);
		expect(routes).toMatch(/"Get an invoice"/);
		expect(made.routes()).toMatch(/"Get a project"/);
	});
});
