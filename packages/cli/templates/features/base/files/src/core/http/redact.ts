import { redactSecretPaths } from "@tatara/http";

/**
 * Paths whose parameters are secrets (tokens in links), hidden from the request log and traces:
 * `"/api/invitations/:code"`, or `{ path, secret: ["token"] }` to hide only some parameters.
 */
export const redactPath = redactSecretPaths([
	// tatara:slot secret-paths
]);
