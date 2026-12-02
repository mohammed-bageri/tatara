import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer, organization } from "better-auth/plugins";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	keycloakPrincipal,
	keycloakTokens,
	keycloakVerifier,
	organizationOf,
	organizationsOf,
	rolesOf,
} from "./index.ts";
import { useTestKeys } from "./testing.ts";

const logger = pino({ level: "silent" });
const verifier = keycloakVerifier({
	url: "http://keycloak.test/",
	realm: "app",
	audience: "app-api",
});
const keycloakToken = await useTestKeys(verifier);

type Db = Record<string, Record<string, unknown>[]>;
const empty = (): Db => ({
	user: [],
	session: [],
	account: [],
	verification: [],
	organization: [],
	member: [],
	invitation: [],
});
let db = empty();

type CreateHook = (model: string, data: Record<string, unknown>) => void | Promise<void>;
let beforeCreate: CreateHook | undefined;
let uniqueViolations = 0;

/** The memory adapter plus the primary-key and email uniqueness a real database enforces. */
function uniqueMemoryAdapter(): ReturnType<typeof memoryAdapter> {
	const base = memoryAdapter(db);
	return (options) => {
		const adapter = base(options);
		return {
			...adapter,
			async create(input) {
				const data = input.data as Record<string, unknown>;
				await beforeCreate?.(input.model, data);
				const rows = db[input.model] ?? [];
				const taken =
					(data.id !== undefined && rows.some((r) => r.id === data.id)) ||
					(input.model === "user" && rows.some((r) => r.email === data.email));
				if (taken) {
					uniqueViolations++;
					// drizzle wraps the driver error, so the pg code sits on `cause`
					throw new Error("Failed query", { cause: { code: "23505" } });
				}
				return adapter.create(input);
			},
		};
	};
}

function makeAuth(organizations: boolean) {
	return betterAuth({
		secret: "test-secret-that-is-at-least-32-characters",
		baseURL: "http://localhost",
		database: uniqueMemoryAdapter(),
		plugins: [bearer(), organization(), keycloakTokens({ verifier, logger, organizations })],
	});
}

const principalOf = async (token: string, organizations = false) =>
	keycloakPrincipal(makeAuth(organizations), `Bearer ${token}`);

beforeEach(() => {
	db = empty();
	beforeCreate = undefined;
	uniqueViolations = 0;
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("keycloakVerifier", () => {
	it("derives the realm issuer", () => {
		expect(verifier.issuer).toBe("http://keycloak.test/realms/app");
	});

	it("fetches keys from jwksUrl when given", async () => {
		const { publicKey, privateKey } = await generateKeyPair("RS256");
		const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
		const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json({ keys: [jwk] }));
		vi.stubGlobal("fetch", fetchMock);
		const custom = keycloakVerifier({
			url: "https://auth.example.com",
			realm: "app",
			audience: "app-api",
			jwksUrl: "http://keycloak.internal:8080/realms/app/protocol/openid-connect/certs",
		});
		const token = await new SignJWT({})
			.setProtectedHeader({ alg: "RS256", kid: "k1" })
			.setSubject("s1")
			.setIssuer(custom.issuer)
			.setAudience("app-api")
			.setExpirationTime("5m")
			.sign(privateKey);
		expect((await custom.verify(token)).sub).toBe("s1");
		expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
			"http://keycloak.internal:8080/realms/app/protocol/openid-connect/certs",
		);
		// the issuer stays the public URL
		expect(custom.issuer).toBe("https://auth.example.com/realms/app");
	});
});

describe("keycloakTokens + keycloakPrincipal", () => {
	it("turns a valid token into the token subject's principal", async () => {
		const sub = crypto.randomUUID();
		const principal = await principalOf(await keycloakToken({ sub, roles: ["teacher"] }));
		expect(principal).toMatchObject({ userId: sub, kind: "user", orgId: null });
		// no organization claim: better-auth membership decides the orgs
		expect(principal?.orgs).toBeUndefined();
		expect(principal?.roles).toContain("teacher");
	});

	it("creates the local user and links a keycloak account on first use", async () => {
		const sub = crypto.randomUUID();
		await principalOf(await keycloakToken({ sub, email: "KC@example.com" }));
		expect(db.user?.find((u) => u.id === sub)).toMatchObject({ email: "kc@example.com" });
		expect(db.account?.find((a) => a.userId === sub)).toMatchObject({
			providerId: "keycloak",
			accountId: sub,
		});
	});

	it.each([
		["an expired token", { expiresIn: Math.floor(Date.now() / 1000) - 60 }],
		["a token from another issuer", { issuer: "https://evil.example.com/realms/app" }],
		["a token for another audience", { audience: "someone-else" }],
	])("rejects %s", async (_label, options) => {
		expect(await principalOf(await keycloakToken(options))).toBeNull();
	});

	it("rejects a token signed with an unknown key", async () => {
		const { privateKey } = await generateKeyPair("RS256");
		const forged = await new SignJWT({ roles: ["admin"] })
			.setProtectedHeader({ alg: "RS256", kid: "test" })
			.setSubject(crypto.randomUUID())
			.setIssuer(verifier.issuer)
			.setAudience(verifier.audience)
			.setExpirationTime("5m")
			.sign(privateKey);
		expect(await principalOf(forged)).toBeNull();
	});

	it("ignores headers that are not bearer tokens", async () => {
		const auth = makeAuth(false);
		expect(await keycloakPrincipal(auth, undefined)).toBeNull();
		expect(await keycloakPrincipal(auth, "Basic abc")).toBeNull();
		expect(await keycloakPrincipal(auth, "Bearer not-a-token")).toBeNull();
	});

	it.each([
		["client_id", { clientId: "billing" }],
		["the pre-25 clientId", { claims: { clientId: "billing" } }],
	])(
		"treats a client-credentials token (%s) as a service without a user row",
		async (_l, options) => {
			const sub = crypto.randomUUID();
			const principal = await principalOf(
				await keycloakToken({ sub, username: "service-account-billing", ...options }),
			);
			expect(principal).toMatchObject({ userId: sub, kind: "service" });
			expect(db.user).toHaveLength(0);
		},
	);

	it.each([
		["typ Bearer and azp, as on every access token", { claims: { typ: "Bearer", azp: "web" } }],
		["a service-account- username without client_id", { username: "service-account-billing" }],
		["client_id from a custom mapper", { clientId: "web" }],
	])("keeps a user token with %s a user", async (_l, options) => {
		const sub = crypto.randomUUID();
		const principal = await principalOf(await keycloakToken({ sub, ...options }));
		expect(principal).toMatchObject({ userId: sub, kind: "user" });
		expect(db.user?.map((u) => u.id)).toEqual([sub]);
	});

	it("creates one user and one account for concurrent first requests", async () => {
		const sub = crypto.randomUUID();
		const token = await keycloakToken({ sub, organization: ["org-1"] });
		// every request reads "no user" before any of them writes
		beforeCreate = () => new Promise((resolve) => setTimeout(resolve, 5));
		const principals = await Promise.all(Array.from({ length: 5 }, () => principalOf(token, true)));
		expect(principals.map((p) => p?.kind)).toEqual(Array(5).fill("user"));
		expect(uniqueViolations).toBeGreaterThan(0);
		expect(db.user?.filter((u) => u.id === sub)).toHaveLength(1);
		expect(db.account?.filter((a) => a.userId === sub)).toHaveLength(1);
		expect(db.organization).toHaveLength(1);
	});

	it("rethrows database errors that are not a lost race", async () => {
		beforeCreate = () => {
			throw new Error("connection refused");
		};
		await expect(principalOf(await keycloakToken())).rejects.toThrow("connection refused");
	});

	it("adds the missing keycloak account to an existing user", async () => {
		const sub = crypto.randomUUID();
		db.user?.push({ id: sub, email: `${sub}@example.com`, name: "x", emailVerified: true });
		await principalOf(await keycloakToken({ sub, email: `${sub}@example.com` }));
		expect(db.account?.filter((a) => a.userId === sub)).toMatchObject([
			{ providerId: "keycloak", accountId: sub },
		]);
	});

	it("rejects a token whose email belongs to another account", async () => {
		db.user?.push({ id: "other", email: "taken@example.com", name: "x", emailVerified: true });
		const sub = crypto.randomUUID();
		expect(await principalOf(await keycloakToken({ sub, email: "taken@example.com" }))).toBeNull();
		expect(db.user?.find((u) => u.id === sub)).toBeUndefined();
	});

	it("does not store an email Keycloak has not verified", async () => {
		const sub = crypto.randomUUID();
		await principalOf(
			await keycloakToken({ sub, email: "victim@example.com", emailVerified: false }),
		);
		const user = db.user?.find((u) => u.id === sub);
		expect(user?.email).not.toBe("victim@example.com");
		expect(user?.emailVerified).toBe(false);
	});

	it("records the token's organization and membership when asked", async () => {
		const sub = crypto.randomUUID();
		const principal = await principalOf(
			await keycloakToken({ sub, organization: ["school-1"] }),
			true,
		);
		expect(principal?.orgId).toBe("school-1");
		expect(principal?.orgs).toEqual(["school-1"]);
		expect(db.organization?.map((o) => o.id)).toEqual(["school-1"]);
		expect(db.member?.find((m) => m.userId === sub)).toMatchObject({ organizationId: "school-1" });
	});
});

describe("claims", () => {
	it("collects realm, top-level and audience client roles", () => {
		const claims = {
			sub: "s",
			roles: ["a"],
			realm_access: { roles: ["b", "a"] },
			resource_access: { "app-api": { roles: ["c"] }, other: { roles: ["d"] } },
		};
		expect(rolesOf(claims, "app-api").sort()).toEqual(["a", "b", "c"]);
	});

	it.each([
		[["org-a", "org-b"], "org-a"],
		[{ alias: { id: "org-id" } }, "org-id"],
		[{ alias: {} }, "alias"],
		[{}, null],
		[undefined, null],
	])("reads the organization from %j", (organization, expected) => {
		expect(organizationOf({ sub: "s", organization })).toBe(expected);
	});

	it.each([
		[
			["org-a", "org-b"],
			["org-a", "org-b"],
		],
		[{ a: { id: "org-id" }, b: {} }, ["org-id", "b"]],
		[undefined, []],
	])("reads every organization from %j", (organization, expected) => {
		expect(organizationsOf({ sub: "s", organization })).toEqual(expected);
	});
});
