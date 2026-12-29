/** Better Auth plugins that let AI products sign a person in, for one organisation at a time. */
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { endAccess, heldBy } from "./access.ts";
import {
	type Adapter,
	addresses,
	findOrg,
	isMember,
	type McpOrgs,
	oneAddress,
	requestedAddress,
	requestedClient,
} from "./orgs.ts";

export const ORG_CLAIM = "https://tatara.dev/org";

export interface McpAuthOptions {
	/** The app's public address, e.g. "https://api.example.com" */
	appUrl: string;
	/** Where the app mounts Better Auth; default "/api/auth" */
	authPath?: string;
	/** Pages of the app. Each gets the signed request in its query string */
	pages: { signIn: string; consent: string; pickOrg?: string };
	/** The permissions an AI product may ask for: those of the tools */
	scopes: readonly string[];
	orgs: McpOrgs;
	/**
	 * Lets any program register itself as a client. Only AI products without a published identity
	 * need it; Claude and ChatGPT have one. Default false.
	 */
	allowDynamicRegistration?: boolean;
}

/** Endpoints of the plugins the app doesn't use; managing clients would go around registration. */
const DISABLED_PATHS = [
	"/token",
	"/oauth2/create-client",
	"/oauth2/update-client",
	"/oauth2/delete-client",
	"/oauth2/update-consent",
	"/oauth2/delete-consent",
];

const refuse = (error: string, error_description: string) =>
	new APIError("BAD_REQUEST", {
		error,
		error_description,
		message: `${error}: ${error_description}`,
	});

/** Add `plugins` and `disabledPaths` to the app's Better Auth options. */
export function mcpAuth(options: McpAuthOptions): {
	plugins: BetterAuthPlugin[];
	disabledPaths: string[];
} {
	const { mode } = options.orgs;
	const { pickOrg } = options.pages;
	const address = addresses(options.appUrl);
	if (mode === "pick" && !pickOrg) {
		throw new Error('@tatara/mcp: orgs mode "pick" needs pages.pickOrg');
	}

	let adapter: Adapter | undefined;
	const db = () => {
		if (!adapter) throw new Error("@tatara/mcp: Better Auth has not started");
		return adapter;
	};

	/** The organisation the request being handled is for, if this person belongs to it. */
	async function requestedOrg(user: unknown, session: unknown): Promise<string | undefined> {
		let orgId: unknown;
		if (mode === "address") {
			const slug = address.slugOf((await requestedAddress()) ?? "");
			orgId = slug ? (await findOrg(db(), slug))?.id : undefined;
		} else if (mode === "pick") {
			orgId = (session as { activeOrganizationId?: string } | undefined)?.activeOrganizationId;
		}
		const userId = (user as { id?: string } | undefined)?.id;
		if (typeof orgId !== "string" || !userId) return undefined;
		return (await isMember(db(), userId, orgId)) ? orgId : undefined;
	}

	const guard: BetterAuthPlugin = {
		id: "tatara-mcp",
		init: (context) => {
			adapter = context.adapter as unknown as Adapter;
		},
		hooks: {
			before: [
				{
					// a connection outlives the visit of the staff member who made it
					matcher: (ctx) =>
						["/oauth2/authorize", "/oauth2/continue", "/oauth2/consent"].includes(ctx.path ?? ""),
					handler: createAuthMiddleware(async (ctx) => {
						// the bearer plugin swaps the session after these checks have read the cookie's
						if (ctx.headers?.get("authorization")) {
							throw refuse("invalid_request", "Connect the app in a browser, without a token.");
						}
						const session = await getSessionFromCtx(ctx);
						if ((session?.session as { impersonatedBy?: string } | undefined)?.impersonatedBy) {
							throw refuse(
								"access_denied",
								"You can't connect an app while impersonating someone.",
							);
						}
					}),
				},
				{
					matcher: (ctx) => ctx.path === "/oauth2/consent",
					handler: createAuthMiddleware(async (ctx) => {
						if (ctx.body?.accept !== true) return;
						const resource = await requestedAddress();
						if (mode !== "address" && resource !== address.one) {
							throw refuse("invalid_target", "This sign-in is for another address.");
						}
						const session = await getSessionFromCtx(ctx);
						const orgId = await requestedOrg(session?.user, session?.session);
						if (mode !== "none" && !orgId)
							throw refuse("not_a_member", "You don't belong to this organisation.");
						// the active organisation can change in another tab after the page was shown
						if (mode === "pick" && ctx.body?.organizationId !== orgId) {
							throw refuse("organization_changed", "Your organisation changed. Connect again.");
						}
						// a renewal under way during a disconnect leaves a token behind; a new yes must not revive it
						const clientId = await requestedClient();
						if (!clientId || !session) return;
						const held = { clientId, userId: session.user.id, orgId: orgId ?? null };
						const consent = await db().findOne({ model: "oauthConsent", where: heldBy(held) });
						if (!consent) await endAccess(db(), held);
					}),
				},
			],
		},
	};

	return {
		disabledPaths: [...DISABLED_PATHS],
		plugins: [
			jwt({ disableSettingJwtHeader: true }),
			mcp({
				loginPage: options.pages.signIn,
				consentPage: options.pages.consent,
				resource: address.one,
				scopes: ["offline_access", ...options.scopes],
				accessTokenExpiresIn: 15 * 60,
				codeExpiresIn: 2 * 60,
				// customAccessTokenClaims decides which organisation an address accepts
				enforcePerClientResources: false,
				allowDynamicClientRegistration: options.allowDynamicRegistration ?? false,
				allowUnauthenticatedClientRegistration: options.allowDynamicRegistration ?? false,
				clientRegistrationDefaultApplicationType: "infer",
				...(mode === "none"
					? {}
					: {
							postLogin: {
								page: pickOrg ?? options.pages.consent,
								shouldRedirect: ({ session, isContinuation }) =>
									mode === "pick" && (!isContinuation || !session.activeOrganizationId),
								consentReferenceId: ({ user, session }) => requestedOrg(user, session),
							},
						}),
				async customAccessTokenClaims({ referenceId, resources }) {
					const resource = oneAddress(resources) ?? "";
					const slug = address.slugOf(resource);
					const fits =
						mode === "address"
							? slug && referenceId && (await findOrg(db(), slug))?.id === referenceId
							: resource === address.one && (mode === "none" || referenceId);
					if (!fits) throw refuse("invalid_target", "This sign-in is for another address.");
					return { [ORG_CLAIM]: referenceId ?? null };
				},
			}),
			cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
			guard,
		] as BetterAuthPlugin[],
	};
}
