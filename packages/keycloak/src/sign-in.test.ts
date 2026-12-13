import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { pino } from "pino";
import { beforeEach, describe, expect, it } from "vitest";
import {
	type KeycloakDirectory,
	KeycloakDirectoryError,
	type KeycloakUser,
	keycloakDirectory,
	keycloakSignIn,
} from "./index.ts";

const logger = pino({ level: "silent" });

describe("keycloakDirectory", () => {
	type Call = { url: string; method: string; auth: string | null; body: string | null };

	function fakeKeycloak(routes: Record<string, () => Response>) {
		const calls: Call[] = [];
		const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			const headers = new Headers(init?.headers);
			calls.push({
				url,
				method: init?.method ?? "GET",
				auth: headers.get("authorization"),
				body: typeof init?.body === "string" ? init.body : (init?.body?.toString() ?? null),
			});
			const path = new URL(url).pathname;
			const route = routes[path];
			return route ? route() : new Response("not found", { status: 404 });
		};
		return { calls, fetchFn };
	}

	const tokenRoute = () =>
		Response.json({ access_token: "admin-token", expires_in: 300, token_type: "Bearer" });

	function directoryWith(routes: Record<string, () => Response>) {
		const fake = fakeKeycloak({
			"/realms/ejari/protocol/openid-connect/token": tokenRoute,
			...routes,
		});
		const directory = keycloakDirectory({
			url: "http://keycloak:8080/",
			realm: "ejari",
			clientId: "masar",
			clientSecret: "s3cret",
			fetch: fake.fetchFn,
		});
		return { directory, calls: fake.calls };
	}

	it("finds a user by email with their effective realm roles", async () => {
		const { directory, calls } = directoryWith({
			"/admin/realms/ejari/users": () =>
				Response.json([{ id: "kc-1", email: "alice@ejari.sa", enabled: true }]),
			"/admin/realms/ejari/users/kc-1/role-mappings/realm/composite": () =>
				Response.json([{ name: "masar-admin" }, { name: "default-roles-ejari" }]),
		});

		const user = await directory.findByEmail(" Alice@Ejari.SA ");

		expect(user).toEqual({
			id: "kc-1",
			email: "alice@ejari.sa",
			enabled: true,
			roles: ["masar-admin", "default-roles-ejari"],
		});
		const token = calls[0];
		expect(token?.method).toBe("POST");
		expect(token?.body).toContain("grant_type=client_credentials");
		expect(token?.body).toContain("client_id=masar");
		const search = new URL(calls[1]?.url ?? "");
		expect(search.searchParams.get("email")).toBe("alice@ejari.sa");
		expect(search.searchParams.get("exact")).toBe("true");
		expect(calls[1]?.auth).toBe("Bearer admin-token");
	});

	it("gets a new admin token once when Keycloak rejects the cached one", async () => {
		let issued = 0;
		const { directory, calls } = directoryWith({
			"/realms/ejari/protocol/openid-connect/token": () =>
				Response.json({ access_token: `token-${++issued}`, expires_in: 300 }),
			"/admin/realms/ejari/users": () =>
				calls.at(-1)?.auth === "Bearer token-1"
					? new Response("expired", { status: 401 })
					: Response.json([]),
		});
		expect(await directory.findByEmail("a@ejari.sa")).toBeNull();
		expect(issued).toBe(2);
	});

	it("reuses the admin token until it expires", async () => {
		const { directory, calls } = directoryWith({
			"/admin/realms/ejari/users": () => Response.json([]),
		});
		await directory.findByEmail("a@ejari.sa");
		await directory.findByEmail("b@ejari.sa");
		expect(calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(1);
	});

	it("returns null when no user has exactly that email", async () => {
		const { directory } = directoryWith({
			"/admin/realms/ejari/users": () =>
				Response.json([{ id: "kc-2", email: "alice.b@ejari.sa", enabled: true }]),
		});
		expect(await directory.findByEmail("alice@ejari.sa")).toBeNull();
	});

	it("fails with the step and status, never the secret", async () => {
		const { directory } = directoryWith({
			"/realms/ejari/protocol/openid-connect/token": () =>
				new Response("bad client", { status: 401 }),
		});
		const error = await directory.findByEmail("a@ejari.sa").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(KeycloakDirectoryError);
		expect(String((error as Error).message)).toContain("401");
		expect(String((error as Error).message)).not.toContain("s3cret");
	});
});

describe("keycloakSignIn", () => {
	let people: Record<string, KeycloakUser>;
	let lookupFails = false;
	const directory: KeycloakDirectory = {
		findByEmail: async (email) => {
			if (lookupFails) throw new KeycloakDirectoryError("user search", 503);
			return people[email.trim().toLowerCase()] ?? null;
		},
	};

	type Row = Record<string, unknown>;
	let db: { user: Row[]; session: Row[]; account: Row[]; verification: Row[] };
	function makeAuth() {
		return betterAuth({
			secret: "test-secret-that-is-at-least-32-characters",
			baseURL: "http://localhost",
			database: memoryAdapter(db),
			emailAndPassword: { enabled: true },
			plugins: [keycloakSignIn({ directory, logger, roles: ["masar-admin", "reviews-approver"] })],
		});
	}

	// a provider such as Google signs a user in with a verified email
	async function verifiedUser(auth: ReturnType<typeof makeAuth>, email: string) {
		const ctx = await auth.$context;
		return ctx.internalAdapter.createUser(
			{ email, name: "Someone", emailVerified: true },
			{ method: "oauth" },
		);
	}
	async function newSession(auth: ReturnType<typeof makeAuth>, userId: string) {
		const ctx = await auth.$context;
		return ctx.internalAdapter.createSession(userId);
	}
	const signUp = async (auth: ReturnType<typeof makeAuth>, email: string) => {
		const user = await verifiedUser(auth, email);
		await newSession(auth, user.id);
		return user;
	};

	beforeEach(() => {
		db = { user: [], session: [], account: [], verification: [] };
		lookupFails = false;
		people = {
			"alice@ejari.sa": {
				id: "kc-1",
				email: "alice@ejari.sa",
				enabled: true,
				roles: ["masar-admin", "default-roles-ejari"],
			},
		};
	});

	it("refuses someone with no Keycloak user, and keeps no user row", async () => {
		const auth = makeAuth();
		await expect(signUp(auth, "carol@ejari.sa")).rejects.toMatchObject({ status: "FORBIDDEN" });
		expect(db.user).toHaveLength(0);
	});

	it("refuses a disabled Keycloak user", async () => {
		const alice = people["alice@ejari.sa"] as KeycloakUser;
		people["alice@ejari.sa"] = { ...alice, enabled: false };
		await expect(signUp(makeAuth(), "alice@ejari.sa")).rejects.toMatchObject({
			status: "FORBIDDEN",
		});
	});

	it("copies only the listed Keycloak roles onto the user", async () => {
		await signUp(makeAuth(), "alice@ejari.sa");
		expect(db.user[0]?.role).toBe("masar-admin");
	});

	it("refreshes the roles on every sign-in", async () => {
		const auth = makeAuth();
		const user = await signUp(auth, "alice@ejari.sa");
		const alice = people["alice@ejari.sa"] as KeycloakUser;
		people["alice@ejari.sa"] = { ...alice, roles: ["reviews-approver"] };
		await newSession(auth, user.id);
		expect(db.user[0]?.role).toBe("reviews-approver");
	});

	it("refuses a sign-in once the Keycloak user is disabled", async () => {
		const auth = makeAuth();
		const user = await signUp(auth, "alice@ejari.sa");
		const alice = people["alice@ejari.sa"] as KeycloakUser;
		people["alice@ejari.sa"] = { ...alice, enabled: false };
		await expect(newSession(auth, user.id)).rejects.toMatchObject({ status: "FORBIDDEN" });
	});

	it("refuses with KEYCLOAK_UNAVAILABLE, not a crash, when Keycloak can't be asked", async () => {
		const auth = makeAuth();
		const user = await signUp(auth, "alice@ejari.sa");
		lookupFails = true;
		await expect(newSession(auth, user.id)).rejects.toMatchObject({
			status: "SERVICE_UNAVAILABLE",
			body: { code: "KEYCLOAK_UNAVAILABLE" },
		});
	});

	it("refuses an email nobody verified, even when Keycloak has that user", async () => {
		const auth = makeAuth();
		await expect(
			auth.api.signUpEmail({
				body: { email: "alice@ejari.sa", password: "password-1234", name: "Not Alice" },
			}),
		).rejects.toMatchObject({ status: "FORBIDDEN" });
		expect(db.user).toHaveLength(0);
	});
});
