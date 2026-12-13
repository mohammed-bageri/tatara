/** A Keycloak realm's users, read through the admin API with a service-account client. */
export interface KeycloakUser {
	id: string;
	email: string;
	enabled: boolean;
	/** effective realm roles, composites expanded */
	roles: string[];
}

export interface KeycloakDirectory {
	/** The user whose email is exactly this one (case-insensitive), or null. */
	findByEmail(email: string): Promise<KeycloakUser | null>;
}

export interface KeycloakDirectoryOptions {
	/** Reachable from the server, e.g. http://keycloak:8080 */
	url: string;
	realm: string;
	/** A confidential client with a service account holding realm-management `view-users`. */
	clientId: string;
	clientSecret: string;
	fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

/** A failed admin API call. The message names the step and status only. */
export class KeycloakDirectoryError extends Error {
	constructor(step: string, status: number) {
		super(`keycloak ${step} failed with status ${status}`);
		this.name = "KeycloakDirectoryError";
	}
}

export function keycloakDirectory(options: KeycloakDirectoryOptions): KeycloakDirectory {
	const base = options.url.replace(/\/$/, "");
	const realm = encodeURIComponent(options.realm);
	const fetchFn = options.fetch ?? fetch;
	let token: { value: string; expiresAt: number } | undefined;

	async function adminToken(): Promise<string> {
		if (token && token.expiresAt > Date.now()) return token.value;
		const res = await fetchFn(`${base}/realms/${realm}/protocol/openid-connect/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "client_credentials",
				client_id: options.clientId,
				client_secret: options.clientSecret,
			}).toString(),
		});
		if (!res.ok) throw new KeycloakDirectoryError("token request", res.status);
		const body = (await res.json()) as { access_token: string; expires_in: number };
		// renew 30s early so a token never expires mid-lookup
		token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 30) * 1000 };
		return token.value;
	}

	async function get<T>(step: string, path: string): Promise<T> {
		const call = async () =>
			fetchFn(`${base}/admin/realms/${realm}${path}`, {
				headers: { authorization: `Bearer ${await adminToken()}` },
			});
		let res = await call();
		if (res.status === 401) {
			// Keycloak restarted, or the session behind the cached token ended: get a new one once
			token = undefined;
			res = await call();
		}
		if (!res.ok) throw new KeycloakDirectoryError(step, res.status);
		return (await res.json()) as T;
	}

	return {
		async findByEmail(email) {
			const wanted = email.trim().toLowerCase();
			const query = new URLSearchParams({
				email: wanted,
				exact: "true",
				briefRepresentation: "true",
			});
			const users = await get<{ id: string; email?: string; enabled?: boolean }[]>(
				"user search",
				`/users?${query}`,
			);
			const user = users.find((u) => u.email?.toLowerCase() === wanted);
			if (!user) return null;
			const roles = await get<{ name: string }[]>(
				"role lookup",
				`/users/${encodeURIComponent(user.id)}/role-mappings/realm/composite`,
			);
			return {
				id: user.id,
				email: wanted,
				enabled: user.enabled === true,
				roles: roles.map((r) => r.name),
			};
		},
	};
}
