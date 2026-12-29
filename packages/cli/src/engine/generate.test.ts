import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Addon, AppOptions, AuthMethod } from "../features/types.ts";
import { envModule, isFrameworkTest, renderApp } from "./generate.ts";
import { validateOptions } from "./resolve.ts";
import { hasSlots } from "./slots.ts";

const ADDONS: Addon[] = ["authz", "jobs", "admin", "storage", "email", "i18n"];
const METHODS: AuthMethod[] = ["email-otp", "phone-otp", "password", "orgs"];

function combinations(): AppOptions[] {
	const out: AppOptions[] = [];
	for (const pm of ["pnpm", "npm", "bun"] as const) {
		out.push({
			name: "plain",
			orm: "none",
			database: "none",
			auth: "none",
			authMethods: [],
			addons: ["jobs", "email", "i18n", "storage"],
			packageManager: pm,
		});
		for (const orm of ["drizzle", "prisma"] as const) {
			for (const database of ["postgres", "mysql"] as const) {
				out.push({
					name: "app",
					orm,
					database,
					auth: "none",
					authMethods: [],
					addons: [],
					packageManager: pm,
				});
				out.push({
					name: "app",
					orm,
					database,
					auth: "better-auth",
					authMethods: ["keycloak"],
					addons: ADDONS,
					packageManager: pm,
				});
				out.push({
					name: "app",
					orm,
					database,
					auth: "better-auth",
					authMethods: METHODS,
					addons: ADDONS,
					packageManager: pm,
				});
				out.push({
					name: "app",
					orm,
					database,
					auth: "better-auth",
					authMethods: ["password"],
					addons: ["authz"],
					packageManager: pm,
				});
				for (const authMethods of [["password"], METHODS] as AuthMethod[][]) {
					out.push({
						name: "app",
						orm,
						database,
						auth: "better-auth",
						authMethods,
						addons: ["entitlements", "cache", "admin"],
						packageManager: pm,
					});
				}
				for (const addons of [
					["audit", "delete-guards"],
					["audit", "authz"],
				] as Addon[][]) {
					out.push({
						name: "app",
						orm,
						database,
						auth: "better-auth",
						authMethods: ["password", "orgs"],
						addons,
						packageManager: pm,
					});
				}
			}
		}
	}
	return out.map(validateOptions);
}

const TOKENS = /__(APP_NAME|APP_DB|PM_RUN|PM_EXEC|BIOME_VERSION)__|__(name|module)[A-Z]\w*__/;

describe("renderApp", () => {
	it.each(
		combinations().map((o) => [
			`${o.orm}/${o.database}/${o.auth}/${o.addons.length}/${o.packageManager}`,
			o,
		]),
	)("%s leaves no tokens or markers behind", async (_label, options) => {
		const files = await renderApp(options as AppOptions);
		for (const [path, text] of files) {
			expect(TOKENS.test(text), `${path} has an unreplaced token`).toBe(false);
			expect(hasSlots(text), `${path} has an unfilled slot marker`).toBe(false);
		}
		const pkg = JSON.parse(files.get("package.json") ?? "{}") as {
			dependencies: Record<string, string>;
		};
		for (const [name, version] of Object.entries(pkg.dependencies)) {
			// third-party libraries are pinned; tatara's own packages take patch and minor fixes
			const expected = name.startsWith("@tatara/") ? /^\^\d/ : /^\d/;
			expect(version, name).toMatch(expected);
		}
	});

	it("produces the expected file set for a full better-auth app", async () => {
		const files = await renderApp(
			validateOptions({
				name: "app",
				orm: "drizzle",
				database: "postgres",
				auth: "better-auth",
				authMethods: METHODS,
				addons: ADDONS,
				packageManager: "pnpm",
			}),
		);
		expect([...files.keys()].sort()).toMatchSnapshot();
	});

	it("leaves tatara's own framework tests out unless asked (e2e asks)", async () => {
		const options = validateOptions({
			name: "app",
			orm: "drizzle",
			database: "postgres",
			auth: "better-auth",
			authMethods: METHODS,
			addons: ADDONS,
			packageManager: "pnpm",
		});
		const framework = (files: Map<string, string>) => [...files.keys()].filter(isFrameworkTest);
		expect(framework(await renderApp(options))).toEqual([]);
		const withTests = framework(await renderApp(options, { frameworkTests: true }));
		expect(withTests).toContain("tests/tatara/authz.test.ts");
		expect(withTests).toContain("tests/tatara/config-env.test.ts");
		// the example module's tests stay: they show how an app tests its own code
		expect([...(await renderApp(options)).keys()]).toContain(
			"src/modules/example/tests/greeting.test.ts",
		);
	});

	it("declares the entitlements registry and picks the ORM's store and tables", async () => {
		const render = (orm: "drizzle" | "prisma", addons: Addon[]) =>
			renderApp(
				validateOptions({
					name: "app",
					orm,
					database: "mysql",
					auth: "better-auth",
					authMethods: ["password"],
					addons,
					packageManager: "pnpm",
				}),
			);
		const drizzle = await render("drizzle", ["entitlements"]);
		const config = JSON.parse(drizzle.get("tatara.json") ?? "{}") as { registries?: unknown };
		expect(config.registries).toEqual([
			{ name: "entitlements", glob: "src/{modules,core}/*/entitlements/index.ts" },
		]);
		expect(drizzle.get("src/core/entitlements/db/entitlements.schema.ts")).toContain("mysqlTable");
		expect(drizzle.get("src/core/entitlements/index.ts")).toContain('singleTenant: "default"');
		expect(drizzle.has("src/modules/entitlements/routes/entitlements-admin.routes.ts")).toBe(false);
		const prisma = await render("prisma", ["entitlements", "admin"]);
		expect(prisma.get("src/core/entitlements/index.ts")).toContain("prismaEntitlementsStore");
		expect(prisma.has("prisma/models/entitlements.prisma")).toBe(true);
		expect(prisma.has("src/modules/entitlements/routes/entitlements-admin.routes.ts")).toBe(true);
		const without = JSON.parse((await render("drizzle", [])).get("tatara.json") ?? "{}") as object;
		expect(without).not.toHaveProperty("registries");
	});

	it("declares the audit and delete-guard registries and wires authz into the audit log", async () => {
		const render = (orm: "drizzle" | "prisma", database: "postgres" | "mysql", addons: Addon[]) =>
			renderApp(
				validateOptions({
					name: "app",
					orm,
					database,
					auth: "better-auth",
					authMethods: ["password"],
					addons,
					packageManager: "pnpm",
				}),
			);
		const drizzle = await render("drizzle", "mysql", ["audit", "delete-guards", "authz"]);
		const config = JSON.parse(drizzle.get("tatara.json") ?? "{}") as { registries?: unknown };
		expect(config.registries).toEqual([
			{ name: "auditActions", glob: "src/{modules,core}/*/audit/index.ts" },
			{
				name: "deleteGuards",
				glob: "src/{modules,core}/*/delete-guards/*.ts",
				export: "guard",
				type: { import: "#core/delete-guards/index", name: "AppDeleteGuard" },
				unique: "name",
			},
		]);
		expect(drizzle.get("src/core/audit/db/audit.schema.ts")).toContain("mysqlTable");
		expect(drizzle.get("src/core/audit/index.ts")).toContain('singleTenant: "default"');
		expect(drizzle.get("src/modules/authz/services/authz.ts")).toContain(
			"onAudit: (change) => audit(fromAuthzChange(change)),",
		);
		expect(drizzle.has("src/modules/audit/routes/audit.routes.ts")).toBe(true);
		expect(drizzle.has("src/core/delete-guards/index.ts")).toBe(true);
		const prisma = await render("prisma", "postgres", ["audit"]);
		expect(prisma.get("src/core/audit/index.ts")).toContain("prismaAuditStore(db)");
		expect(prisma.has("prisma/models/audit.prisma")).toBe(true);
		// without authz there is no permission to guard the routes with
		expect(prisma.has("src/modules/audit/routes/audit.routes.ts")).toBe(false);
		expect(prisma.has("src/modules/authz/audit/index.ts")).toBe(false);
	});

	it("produces the expected file set for a minimal app", async () => {
		const files = await renderApp(
			validateOptions({
				name: "app",
				orm: "none",
				database: "none",
				auth: "none",
				authMethods: [],
				addons: [],
				packageManager: "npm",
			}),
		);
		expect([...files.keys()].sort()).toMatchSnapshot();
	});

	it("sets every HTTP app up for Hono CLI", async () => {
		const files = await renderApp(
			validateOptions({
				name: "app",
				orm: "drizzle",
				database: "postgres",
				auth: "better-auth",
				authMethods: ["password"],
				addons: ["entitlements", "cache", "admin"],
				packageManager: "pnpm",
			}),
		);
		expect(files.get("src/apps/api/app.ts")).toMatch(/\nexport default app;\n$/);
		expect(files.get("src/apps/admin/app.ts")).toMatch(/\nexport default app;\n$/);
		const pkg = JSON.parse(files.get("package.json") ?? "{}") as {
			devDependencies: Record<string, string>;
		};
		expect(pkg.devDependencies["@hono/cli"]).toBeDefined();
		const agents = files.get("AGENTS.md") ?? "";
		expect(agents).toContain("This is a Hono app");
		expect(agents).toContain("## Hono CLI");
		expect(agents).toContain("pnpm hono request /health src/apps/api/app.ts");
	});

	it("lets pnpm run esbuild's install script, which Hono CLI needs, in every app", async () => {
		const files = await renderApp(
			validateOptions({
				name: "app",
				orm: "none",
				database: "none",
				auth: "none",
				authMethods: [],
				addons: [],
				packageManager: "pnpm",
			}),
		);
		expect(files.get("pnpm-workspace.yaml")).toContain('  "esbuild": true');
	});

	it("only includes compose services the options need", async () => {
		const files = await renderApp(
			validateOptions({
				name: "app",
				orm: "prisma",
				database: "mysql",
				auth: "better-auth",
				authMethods: ["keycloak"],
				addons: ["jobs"],
				packageManager: "pnpm",
			}),
		);
		const compose = files.get("compose.yaml") ?? "";
		expect(compose).toContain("mysql:");
		expect(compose).toContain("keycloak:");
		expect(compose).toContain("redis:");
		expect(compose).not.toContain("postgres:");
		expect(compose).not.toContain("mailpit:");
	});

	const app = (overrides: Partial<AppOptions>) =>
		renderApp(
			validateOptions({
				name: "app",
				orm: "drizzle",
				database: "postgres",
				auth: "none",
				authMethods: [],
				addons: [],
				packageManager: "pnpm",
				...overrides,
			}),
		);

	it("builds on Alpine, and on Debian slim only with Temporal", async () => {
		const alpine = (await app({})).get("Dockerfile") ?? "";
		expect(alpine).toContain("ARG NODE_IMAGE=node:24-alpine\nFROM ${NODE_IMAGE} AS base");
		expect(alpine).not.toContain("slim");
		const temporal = (await app({ addons: ["temporal"] })).get("Dockerfile") ?? "";
		// a later ARG default wins, so this one Dockerfile serves both
		expect(temporal).toMatch(
			/ARG NODE_IMAGE=node:24-alpine\n.*\nARG NODE_IMAGE=node:24-slim\nFROM/,
		);
		expect(temporal).toContain('-path "*/@temporalio/core-bridge/releases/*" -prune');
		expect(alpine).not.toContain("core-bridge");
	});

	it.each(["pnpm", "npm", "bun"] as const)(
		"ships only production dependencies and dist on the plain Node image (%s)",
		async (packageManager) => {
			const dockerfile = (await app({ packageManager })).get("Dockerfile") ?? "";
			const runtime = dockerfile.slice(dockerfile.indexOf("FROM ${NODE_IMAGE} AS runtime"));
			const deps = dockerfile.slice(
				dockerfile.indexOf("FROM base AS deps"),
				dockerfile.indexOf("FROM ${NODE_IMAGE} AS runtime"),
			);
			expect(deps).toMatch(/--prod\b|--omit=dev|--production/);
			expect(runtime).toContain("COPY --from=deps /app/node_modules ./node_modules");
			expect(runtime).toContain("COPY --from=build /app/dist ./dist");
			expect(runtime).not.toMatch(/\b(pnpm|npm|bun) (install|ci)\b/);
			expect(runtime).toContain("/ready");
			expect(runtime.indexOf("USER node")).toBeLessThan(runtime.indexOf("CMD"));
		},
	);

	it("keeps only the chosen database's Prisma query compiler", async () => {
		const pg = (await app({ orm: "prisma" })).get("Dockerfile") ?? "";
		const my = (await app({ orm: "prisma", database: "mysql" })).get("Dockerfile") ?? "";
		expect(pg).toContain('! -name "*.postgresql.*" -delete');
		expect(pg).not.toContain('"*.mysql.*"');
		expect(my).toContain('! -name "*.mysql.*" -delete');
		expect((await app({})).get("Dockerfile")).not.toContain("query_compiler");
	});

	it.each(["drizzle", "prisma"] as const)(
		"runs the app's connectionSetup on every new %s Postgres connection",
		async (orm) => {
			const files = await app({ orm });
			expect(files.get("src/core/db/client.ts")).toContain("onConnect: connectionSetup,");
			expect(files.get("src/core/db/connection.ts")).toContain(
				"export async function connectionSetup(client: ClientBase)",
			);
		},
	);
});

describe("generated env.ts loads .env for tools run without --env-file", () => {
	const source = envModule([]);
	const loader = source
		.split("\n")
		.filter((line) => line.includes('from "node:fs"') || line.includes("process.loadEnvFile"));

	it("loads .env before anything reads NODE_ENV", () => {
		expect(loader).toHaveLength(2);
		expect(source.indexOf("process.loadEnvFile")).toBeLessThan(
			source.indexOf("createLocalDefault("),
		);
	});

	const probe = (env: Record<string, string>, dotenv?: string) => {
		const dir = mkdtempSync(join(tmpdir(), "tatara-env-"));
		if (dotenv !== undefined) writeFileSync(join(dir, ".env"), dotenv);
		writeFileSync(
			join(dir, "probe.mjs"),
			`${loader.join("\n")}\nconsole.log(JSON.stringify(process.env.X ?? null));\n`,
		);
		const { NODE_ENV: _drop, X: _x, ...rest } = process.env;
		return execFileSync(process.execPath, ["probe.mjs"], {
			cwd: dir,
			env: { ...rest, ...env },
			encoding: "utf8",
		}).trim();
	};

	it("reads .env when NODE_ENV is unset", () => {
		expect(probe({}, "NODE_ENV=development\nX=1\n")).toBe('"1"');
	});
	it("leaves .env alone once NODE_ENV is set (scripts, tests, production)", () => {
		expect(probe({ NODE_ENV: "test" }, "X=1\n")).toBe("null");
	});
	it("does nothing without a .env", () => {
		expect(probe({})).toBe("null");
	});
});

it("lets every install script of the ai add-on run, or pnpm refuses the install", async () => {
	const files = await renderApp({
		name: "app",
		orm: "none",
		database: "none",
		auth: "none",
		authMethods: [],
		addons: ["ai"],
		packageManager: "pnpm",
	});
	expect(files.get("pnpm-workspace.yaml")).toMatch(/"?protobufjs"?: true/);
});

it.each([["orgs"], []] as AuthMethod[][])(
	"checks permissions and plans the same way in every process (%s)",
	async (...methods) => {
		const files = await renderApp(
			validateOptions({
				name: "app",
				orm: "drizzle",
				database: "postgres",
				auth: "better-auth",
				authMethods: ["password", ...methods],
				addons: ["authz", "cache", "entitlements", "mcp"],
				packageManager: "pnpm",
			}),
		);
		expect(files.get("src/modules/authz/services/authz.ts")).toContain("sharedCache: cache,");
		const service = files.get("src/modules/mcp/services/mcp.ts") ?? "";
		expect(service.includes('orgId ?? "default"')).toBe(methods.length === 0);
	},
);
