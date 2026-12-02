/**
 * A path whose parameters carry secrets (invitation codes, unsubscribe tokens): `"/api/invitations/:code"`
 * hides every parameter; `{ path, secret: ["token"] }` hides only those named.
 */
export type SecretPath = string | { path: string; secret: readonly string[] };

const SEGMENT = "[^/?#]+";
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compile(entry: SecretPath): { pattern: RegExp; replace: (...groups: string[]) => string } {
	const path = typeof entry === "string" ? entry : entry.path;
	const parts = path.split(/(:[A-Za-z_][\w]*)/);
	const params = parts.filter((p) => p.startsWith(":")).map((p) => p.slice(1));
	if (params.length === 0) throw new Error(`Secret path "${path}" has no :parameters`);
	const secret = new Set(typeof entry === "string" ? params : entry.secret);
	for (const name of secret)
		if (!params.includes(name)) throw new Error(`Secret path "${path}" has no :${name}`);
	const source = parts
		.map((p) => (p.startsWith(":") ? `(${SEGMENT})` : escapeRegExp(p)))
		.join("")
		// a parameter must be a whole segment: /api/invitations/:code never matches /api/invitations-old/x
		.concat("(?=[/?#\\s]|$)");
	return {
		pattern: new RegExp(source, "g"),
		replace: (...groups) => {
			let i = 0;
			return parts
				.map((p) => {
					if (!p.startsWith(":")) return p;
					const value = groups[i++] ?? "";
					return secret.has(p.slice(1)) ? p : value;
				})
				.join("");
		},
	};
}

/**
 * Replaces secret path parameters with their names, for `createApp({ redactPath })` (the request
 * log) and `startTelemetry({ redactPath })` (span names and attributes). Works on a path, a full
 * URL or a span name ("GET /api/invitations/ABC"): the match is not anchored.
 */
export function redactSecretPaths(paths: readonly SecretPath[]): (text: string) => string {
	const compiled = paths.map(compile);
	return (text) =>
		compiled.reduce(
			(out, { pattern, replace }) =>
				out.replace(pattern, (_match, ...rest: unknown[]) => {
					const groups = rest.slice(0, -2).filter((g): g is string => typeof g === "string");
					return replace(...groups);
				}),
			text,
		);
}
