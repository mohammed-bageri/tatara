export interface Scenario {
	name: string;
	orm: "drizzle" | "prisma" | "none";
	database: "postgres" | "mysql" | "none";
	auth: "better-auth" | "none";
	authMethods?: ("email-otp" | "phone-otp" | "password" | "keycloak" | "orgs")[];
	addons: (
		| "authz"
		| "api-keys"
		| "entitlements"
		| "audit"
		| "delete-guards"
		| "jobs"
		| "temporal"
		| "events"
		| "cache"
		| "notifications"
		| "realtime"
		| "observability"
		| "admin"
		| "storage"
		| "email"
		| "i18n"
		| "ai"
		| "mcp"
	)[];
	pm: "pnpm" | "npm" | "bun";
	/** after the other steps: `tatara eject <eject> --with-dependents`, then install and verify */
	eject?: string;
	/**
	 * Create the app with this published @tatara/cli (npx, packages from npm), then
	 * `tatara upgrade` it with the packed CLI and verify. Upgrade scenarios stop there.
	 */
	from?: string;
	flags: string[];
}

function scenario(name: string, s: Omit<Scenario, "name" | "flags">): Scenario {
	const flags = [
		"--orm",
		s.orm,
		"--db",
		s.database,
		"--auth",
		s.auth,
		...(s.authMethods?.length ? ["--auth-methods", s.authMethods.join(",")] : []),
		"--addons",
		s.addons.length ? s.addons.join(",") : "none",
		"--pm",
		s.pm,
	];
	return { name, ...s, flags };
}

const ALL_ADDONS = [
	"authz",
	"api-keys",
	"jobs",
	"cache",
	"notifications",
	"realtime",
	"observability",
	"admin",
	"storage",
	"email",
	"i18n",
	"ai",
] as const;
const NO_AUTH_ADDONS = [
	"jobs",
	"cache",
	"observability",
	"storage",
	"email",
	"i18n",
	"ai",
] as const;
const ALL_METHODS = ["email-otp", "phone-otp", "password", "orgs"] as const;

const core: Scenario[] = [];
for (const orm of ["drizzle", "prisma"] as const) {
	for (const database of ["postgres", "mysql"] as const) {
		const short = `${orm === "drizzle" ? "dz" : "pr"}-${database === "postgres" ? "pg" : "my"}`;
		// the events add-on is Postgres + Drizzle only
		const events = orm === "drizzle" && database === "postgres" ? (["events"] as const) : [];
		core.push(
			scenario(`${short}-better-auth-full`, {
				orm,
				database,
				auth: "better-auth",
				authMethods: [...ALL_METHODS],
				addons: [...ALL_ADDONS, ...events],
				pm: "pnpm",
			}),
			scenario(`${short}-keycloak-full`, {
				orm,
				database,
				auth: "better-auth",
				authMethods: ["keycloak"],
				addons: [...ALL_ADDONS, ...events],
				pm: "pnpm",
			}),
			scenario(`${short}-no-auth-full`, {
				orm,
				database,
				auth: "none",
				addons: [...NO_AUTH_ADDONS, ...events],
				pm: "pnpm",
			}),
			scenario(`${short}-minimal`, { orm, database, auth: "none", addons: [], pm: "pnpm" }),
		);
	}
}

export const SCENARIOS: Scenario[] = [
	scenario("no-db-minimal", {
		orm: "none",
		database: "none",
		auth: "none",
		addons: [],
		pm: "pnpm",
	}),
	scenario("no-db-addons", {
		orm: "none",
		database: "none",
		auth: "none",
		addons: ["jobs", "cache", "email", "i18n"],
		pm: "pnpm",
	}),
	...core,
	scenario("dz-pg-temporal", {
		orm: "drizzle",
		database: "postgres",
		auth: "none",
		addons: ["temporal", "jobs", "observability"],
		pm: "pnpm",
	}),
	scenario("pr-my-temporal", {
		orm: "prisma",
		database: "mysql",
		auth: "better-auth",
		authMethods: ["keycloak"],
		addons: ["temporal", "storage"],
		pm: "pnpm",
	}),
	scenario("ba-password-authz", {
		orm: "drizzle",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password"],
		addons: ["authz"],
		pm: "pnpm",
		eject: "http",
	}),
	scenario("ba-phone-only", {
		orm: "prisma",
		database: "mysql",
		auth: "better-auth",
		authMethods: ["phone-otp"],
		addons: [],
		pm: "pnpm",
	}),
	scenario("npm-prisma-pg-minimal", {
		orm: "prisma",
		database: "postgres",
		auth: "none",
		addons: [],
		pm: "npm",
	}),
	scenario("npm-dz-my-better-auth", {
		orm: "drizzle",
		database: "mysql",
		auth: "better-auth",
		authMethods: ["email-otp"],
		addons: ["i18n"],
		pm: "npm",
	}),
	scenario("bun-no-db-minimal", {
		orm: "none",
		database: "none",
		auth: "none",
		addons: [],
		pm: "bun",
	}),
	scenario("bun-dz-pg-keycloak", {
		orm: "drizzle",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["keycloak"],
		addons: ["authz"],
		pm: "bun",
	}),
	// entitlements: organizations, the admin app's routes and a shared cache (Redis)
	scenario("dz-pg-entitlements", {
		orm: "drizzle",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password", "orgs"],
		addons: ["authz", "admin", "cache", "entitlements"],
		pm: "pnpm",
	}),
	// one tenant, in-process cache
	scenario("dz-my-entitlements", {
		orm: "drizzle",
		database: "mysql",
		auth: "better-auth",
		authMethods: ["email-otp"],
		addons: ["entitlements"],
		pm: "pnpm",
	}),
	scenario("pr-pg-entitlements", {
		orm: "prisma",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password", "orgs"],
		addons: ["authz", "admin", "entitlements"],
		pm: "pnpm",
	}),
	// audit log with authz's changes copied in, delete guards, organizations
	scenario("dz-pg-audit", {
		orm: "drizzle",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password", "orgs"],
		addons: ["authz", "audit", "delete-guards"],
		pm: "pnpm",
	}),
	// one tenant: the Prisma store on MySQL
	scenario("pr-my-audit", {
		orm: "prisma",
		database: "mysql",
		auth: "better-auth",
		authMethods: ["password"],
		addons: ["authz", "audit", "delete-guards"],
		pm: "pnpm",
	}),
	// Keycloak tokens next to password sign-in, with organizations recorded from the token
	scenario("ba-password-keycloak-orgs", {
		orm: "prisma",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password", "keycloak", "orgs"],
		addons: ["authz", "admin"],
		pm: "pnpm",
	}),
	// AI products connect: every database and ORM, with and without organizations
	scenario("dz-pg-mcp", {
		orm: "drizzle",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password", "orgs"],
		addons: ["authz", "audit", "cache", "entitlements", "ai", "mcp"],
		pm: "pnpm",
	}),
	scenario("pr-pg-mcp", {
		orm: "prisma",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password", "orgs"],
		addons: ["authz", "mcp"],
		pm: "pnpm",
	}),
	...(["drizzle", "prisma"] as const).map((orm) =>
		scenario(`${orm === "drizzle" ? "dz" : "pr"}-my-mcp`, {
			orm,
			database: "mysql",
			auth: "better-auth",
			authMethods: ["email-otp"],
			addons: orm === "drizzle" ? ["authz", "cache", "entitlements", "mcp"] : ["mcp"],
			pm: "pnpm",
		}),
	),
	// apps made by released CLIs, upgraded to this one
	// 0.15.2 adds admin, storage and i18n: files later codemods move or rewrite (as in real apps)
	...(
		[
			["0.15.2", ["authz", "jobs", "notifications", "email", "admin", "storage", "i18n"]],
			["0.21.0", ["authz", "jobs", "notifications", "email"]],
		] as const
	).map(([from, addons]) =>
		scenario(`upgrade-from-${from.replaceAll(".", "-")}`, {
			orm: "drizzle",
			database: "postgres",
			auth: "better-auth",
			authMethods: ["password", "orgs"],
			addons: [...addons],
			pm: "pnpm",
			from,
		}),
	),
	// organizations without the authz add-on: resources still scope every row to the caller's org
	scenario("ba-orgs-no-authz", {
		orm: "drizzle",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password", "orgs"],
		addons: [],
		pm: "pnpm",
	}),
];
