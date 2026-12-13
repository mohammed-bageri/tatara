import type { CoreLogger } from "@tatara/core";
import type { BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import type { KeycloakDirectory } from "./directory.ts";

export interface KeycloakSignInOptions {
	directory: KeycloakDirectory;
	logger: CoreLogger;
	/** The Keycloak realm roles copied onto the user's `role`; all of them when absent. */
	roles?: string[];
}

/**
 * Lets only people with an enabled Keycloak user sign in, however they sign in (e.g. Google),
 * matched by verified email. Their Keycloak realm roles become the user's `role` on every sign-in, which
 * is where tatara's session principal reads roles from. Keycloak itself is never shown to the browser.
 */
export function keycloakSignIn(options: KeycloakSignInOptions) {
	const { directory, logger } = options;
	const allowed = options.roles ? new Set(options.roles) : undefined;

	async function roleFor(email: string, emailVerified: unknown): Promise<string> {
		// an unverified email is only what someone typed; it must never borrow a Keycloak user's roles
		if (emailVerified !== true) {
			logger.info("sign-in refused: email not verified");
			throw new APIError("FORBIDDEN", {
				message: "The email is not verified",
				code: "NOT_A_KEYCLOAK_USER",
			});
		}
		let user: Awaited<ReturnType<KeycloakDirectory["findByEmail"]>>;
		try {
			user = await directory.findByEmail(email);
		} catch (error) {
			// an APIError, so the OAuth callback sends the browser to its error page instead of a 500
			logger.error({ err: error }, "sign-in refused: keycloak lookup failed");
			throw new APIError("SERVICE_UNAVAILABLE", {
				message: "Keycloak could not be reached",
				code: "KEYCLOAK_UNAVAILABLE",
			});
		}
		if (!user?.enabled) {
			logger.info({ found: Boolean(user) }, "sign-in refused: no enabled keycloak user");
			throw new APIError("FORBIDDEN", {
				message: "No Keycloak user for this email",
				code: "NOT_A_KEYCLOAK_USER",
			});
		}
		return user.roles.filter((role) => !allowed || allowed.has(role)).join(",");
	}

	return {
		id: "keycloak-sign-in",
		schema: {
			user: { fields: { role: { type: "string", required: false, input: false } } },
		},
		init(ctx) {
			return {
				options: {
					databaseHooks: {
						user: {
							create: {
								before: async (user) => ({
									data: { ...user, role: await roleFor(user.email, user.emailVerified) },
								}),
							},
						},
						session: {
							create: {
								before: async (session) => {
									const user = await ctx.internalAdapter.findUserById(session.userId);
									if (!user) throw new APIError("FORBIDDEN", { code: "NOT_A_KEYCLOAK_USER" });
									const role = await roleFor(user.email, user.emailVerified);
									if ((user as { role?: string | null }).role !== role)
										await ctx.internalAdapter.updateUser(user.id, { role });
									return { data: session };
								},
							},
						},
					},
				},
			};
		},
	} satisfies BetterAuthPlugin;
}
