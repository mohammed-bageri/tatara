import { type McpAuthOptions, mcpAuth } from "@tatara/mcp";
import { env } from "#core/config/env";

/** How AI products sign a person in. Used by services/auth.ts, so this file must not import it. */
export const mcpSignInOptions: McpAuthOptions = {
	appUrl: env.APP_URL,
	// pages of the app's frontend; each gets the signed request in its query string
	pages: {
		signIn: env.MCP_SIGN_IN_URL,
		consent: env.MCP_CONSENT_URL,
		pickOrg: env.MCP_PICK_ORG_URL,
	},
	// every permission a tool needs: this is what an AI product may ask a person for
	scopes: [
		// tatara:slot scopes
	],
	allowDynamicRegistration: env.MCP_ALLOW_DYNAMIC_REGISTRATION,
	// tatara:slot options
};

export const mcpSignIn = mcpAuth(mcpSignInOptions);
