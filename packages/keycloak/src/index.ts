/** @tatara/keycloak: accept Keycloak access tokens, and sign in only people Keycloak knows, in a better-auth app. */

export {
	type KeycloakDirectory,
	KeycloakDirectoryError,
	type KeycloakDirectoryOptions,
	type KeycloakUser,
	keycloakDirectory,
} from "./directory.ts";
export {
	type KeycloakAuth,
	type KeycloakTokensOptions,
	keycloakPrincipal,
	keycloakTokens,
} from "./plugin.ts";
export { type KeycloakSignInOptions, keycloakSignIn } from "./sign-in.ts";
export {
	isServiceAccount,
	type KeycloakClaims,
	type KeycloakVerifier,
	type KeycloakVerifierOptions,
	keycloakVerifier,
	organizationOf,
	organizationsOf,
	rolesOf,
} from "./verifier.ts";
