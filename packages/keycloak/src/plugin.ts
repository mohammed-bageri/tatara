import { createHash } from "node:crypto";
import type { Principal } from "@tatara/auth";
import type { CoreLogger } from "@tatara/core";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { z } from "zod";
import {
	isServiceAccount,
	type KeycloakClaims,
	type KeycloakVerifier,
	organizationOf,
	organizationsOf,
	rolesOf,
} from "./verifier.ts";

export interface KeycloakTokensOptions {
	verifier: KeycloakVerifier;
	logger: CoreLogger;
	/** Record the token's organization as a better-auth organization + membership. */
	organizations?: boolean;
}

type Adapter = Parameters<NonNullable<BetterAuthPlugin["init"]>>[0]["adapter"];

const ACCOUNT_PROVIDER = "keycloak";

/** A duplicate-key error from Postgres, MySQL, SQLite or Prisma, possibly wrapped by the ORM. */
function isUniqueViolation(error: unknown): boolean {
	for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; depth++) {
		const { code, errno } = e as { code?: unknown; errno?: unknown };
		if (
			code === "23505" ||
			code === "P2002" ||
			code === "ER_DUP_ENTRY" ||
			errno === 1062 ||
			code === "SQLITE_CONSTRAINT_UNIQUE" ||
			code === "SQLITE_CONSTRAINT_PRIMARYKEY"
		)
			return true;
		e = (e as { cause?: unknown }).cause;
	}
	return false;
}

/** Creates a row unless a concurrent request already did; any other error is thrown. */
async function createOnce(adapter: Adapter, input: Parameters<Adapter["create"]>[0]) {
	try {
		await adapter.create(input);
	} catch (error) {
		if (!isUniqueViolation(error)) throw error;
	}
}

/**
 * The keycloak account's id, derived from the subject so concurrent first requests collide on
 * the primary key instead of inserting two accounts (the table has no unique constraint).
 */
function accountIdOf(sub: string): string {
	const hex = createHash("sha256").update(`keycloak:${sub}`).digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function ensureAccount(adapter: Adapter, userId: string): Promise<void> {
	const account = await adapter.findOne({
		model: "account",
		where: [
			{ field: "userId", value: userId },
			{ field: "providerId", value: ACCOUNT_PROVIDER },
		],
	});
	if (account) return;
	const now = new Date();
	await createOnce(adapter, {
		model: "account",
		data: {
			id: accountIdOf(userId),
			userId,
			accountId: userId,
			providerId: ACCOUNT_PROVIDER,
			createdAt: now,
			updatedAt: now,
		},
		forceAllowId: true,
	});
}

async function ensureUser(
	adapter: Adapter,
	claims: KeycloakClaims,
	logger: CoreLogger,
): Promise<boolean> {
	// an unverified email could claim someone else's address, so it is never stored
	const verified = claims.email_verified === true && Boolean(claims.email);
	const email = verified
		? (claims.email as string).toLowerCase()
		: `${claims.sub}@users.keycloak.invalid`;
	const name = claims.name ?? claims.preferred_username ?? claims.sub;
	const findById = () =>
		adapter.findOne<{ id: string }>({
			model: "user",
			where: [{ field: "id", value: claims.sub }],
		});
	const owner = await adapter.findOne<{ id: string }>({
		model: "user",
		where: [{ field: "email", value: email }],
	});
	const existing = await findById();
	if (existing) {
		const emailFree = !owner || owner.id === claims.sub;
		if (!emailFree) logger.warn({ sub: claims.sub }, "keycloak email belongs to another account");
		await adapter.update({
			model: "user",
			where: [{ field: "id", value: claims.sub }],
			update: {
				name,
				...(emailFree ? { email, emailVerified: verified } : {}),
				updatedAt: new Date(),
			},
		});
		await ensureAccount(adapter, claims.sub);
		return true;
	}
	if (owner) {
		// never attach a Keycloak identity to an account that signs in another way
		logger.warn({ sub: claims.sub }, "keycloak token email belongs to another account");
		return false;
	}
	const now = new Date();
	try {
		await adapter.create({
			model: "user",
			data: {
				id: claims.sub,
				email,
				emailVerified: verified,
				name,
				createdAt: now,
				updatedAt: now,
			},
			forceAllowId: true,
		});
	} catch (error) {
		if (!isUniqueViolation(error)) throw error;
		// a concurrent request created this user, or another account took the email
		if (!(await findById())) {
			logger.warn({ sub: claims.sub }, "keycloak token email belongs to another account");
			return false;
		}
	}
	await ensureAccount(adapter, claims.sub);
	return true;
}

async function ensureMembership(adapter: Adapter, orgId: string, userId: string): Promise<void> {
	const org = await adapter.findOne({
		model: "organization",
		where: [{ field: "id", value: orgId }],
	});
	if (!org) {
		await createOnce(adapter, {
			model: "organization",
			data: { id: orgId, name: orgId, slug: orgId, createdAt: new Date() },
			forceAllowId: true,
		});
	}
	const member = await adapter.findOne({
		model: "member",
		where: [
			{ field: "organizationId", value: orgId },
			{ field: "userId", value: userId },
		],
	});
	if (!member) {
		await createOnce(adapter, {
			model: "member",
			data: { organizationId: orgId, userId, role: "member", createdAt: new Date() },
		});
	}
}

/**
 * Lets the API accept access tokens issued by Keycloak (a resource server).
 * Verified tokens become principals; their users and organizations are kept in better-auth's tables.
 */
export function keycloakTokens(options: KeycloakTokensOptions) {
	const { verifier, logger } = options;
	// subjects already synced by this process; tokens are re-verified on every request regardless
	const synced = new Set<string>();
	return {
		id: "keycloak-tokens",
		endpoints: {
			// no path: callable only on the server as auth.api.verifyKeycloakToken
			verifyKeycloakToken: createAuthEndpoint(
				{ method: "POST", body: z.object({ token: z.string() }) },
				async (ctx): Promise<Principal | null> => {
					let claims: KeycloakClaims;
					try {
						claims = await verifier.verify(ctx.body.token);
					} catch (error) {
						logger.debug({ err: error }, "rejected keycloak token");
						return null;
					}
					const isService = isServiceAccount(claims);
					const orgId = organizationOf(claims);
					if (!isService) {
						const key = `${claims.sub}|${orgId ?? ""}|${claims.email ?? ""}`;
						if (!synced.has(key)) {
							const { adapter } = ctx.context;
							if (!(await ensureUser(adapter, claims, logger))) return null;
							if (orgId && options.organizations)
								await ensureMembership(adapter, orgId, claims.sub);
							if (synced.size > 10_000) synced.clear();
							synced.add(key);
						}
					}
					return {
						userId: claims.sub,
						orgId,
						orgRole: null,
						// a realm with organizations decides them; without, better-auth membership does
						...(claims.organization === undefined ? {} : { orgs: organizationsOf(claims) }),
						roles: rolesOf(claims, verifier.audience),
						kind: isService ? "service" : "user",
						claims,
					};
				},
			),
		},
	} satisfies BetterAuthPlugin;
}

/** better-auth with the `keycloakTokens()` plugin. */
export interface KeycloakAuth {
	api: { verifyKeycloakToken(input: { body: { token: string } }): Promise<Principal | null> };
}

/** A principal resolver for `principalMiddleware`: the bearer token, when Keycloak issued it. */
export async function keycloakPrincipal(
	auth: KeycloakAuth,
	authorization: string | undefined,
): Promise<Principal | null> {
	const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
	return token ? auth.api.verifyKeycloakToken({ body: { token } }) : null;
}
