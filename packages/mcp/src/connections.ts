/** The AI products people connected: what a sign-in asks for, the list, and ending one. */
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Principal } from "@tatara/auth";
import type { McpAuthOptions } from "./auth.ts";
import {
	type Adapter,
	addresses,
	findOrg,
	isMember,
	type McpAuthInstance,
	type Org,
	oneAddress,
	type Where,
} from "./orgs.ts";

export interface Connection {
	/** For ending it; a client's own id can be a web address */
	id: string;
	userId: string;
	clientId: string;
	/** Chosen by the client, so show `clientHost` beside it */
	clientName: string | null;
	clientHost: string | null;
	permissions: string[];
	connectedAt: Date;
}

/** What the permission page shows. */
export interface ConnectionRequest {
	clientName: string | null;
	clientHost: string | null;
	/** Where the person's answer goes */
	redirectHost: string | null;
	/** null when the person doesn't belong to it, or the app has none */
	organization: { id: string; name: string } | null;
	permissions: string[];
	/** false: the person can't give this permission, because they aren't in the organisation */
	allowed: boolean;
}

export interface Connections {
	list(orgId: string | null, userId: string): Promise<Connection[]>;
	/** Everyone's in the organisation, newest first; at most 1,000 */
	listOrg(orgId: string): Promise<Connection[]>;
	/** Ends calls and renewal at once. Returns what ended, or null when there is no such connection */
	disconnect(target: {
		id: string;
		orgId: string | null;
		userId?: string;
	}): Promise<Connection | null>;
	/** Reads the signed query string of the permission page; null when it isn't valid any more */
	request(query: string, principal: Principal): Promise<ConnectionRequest | null>;
}

interface Consent {
	id: string;
	userId: string;
	clientId: string;
	referenceId?: string | null;
	scopes: string[];
	createdAt: Date | string;
}
interface Client {
	clientId: string;
	name?: string | null;
	redirectUris?: string[] | null;
}

const hostOf = (address: string | null | undefined) =>
	address && URL.canParse(address) ? new URL(address).host || null : null;
/** A published identity is a web address and proves its host; otherwise where answers go. */
const clientHost = (clientId: string, client?: Client | null) =>
	(clientId.startsWith("https://") ? hostOf(clientId) : null) ?? hostOf(client?.redirectUris?.[0]);

export function createConnections(options: {
	auth: McpAuthInstance;
	/** The same as given to `mcpAuth` */
	authOptions: McpAuthOptions;
}): Connections {
	const { scopes, orgs, appUrl } = options.authOptions;
	const address = addresses(appUrl);
	const context = async () => (await options.auth.$context) as { adapter: Adapter; secret: string };
	const known = (given: readonly string[]) => scopes.filter((scope) => given.includes(scope));

	async function find(adapter: Adapter, where: Where[]): Promise<Connection[]> {
		const consents = await adapter.findMany<Consent>({
			model: "oauthConsent",
			where,
			limit: 1000,
			sortBy: { field: "createdAt", direction: "desc" },
		});
		const ids = [...new Set(consents.map((c) => c.clientId))];
		const clients = ids.length
			? await adapter.findMany<Client>({
					model: "oauthClient",
					where: [{ field: "clientId", operator: "in", value: ids }],
					limit: ids.length,
				})
			: [];
		const byId = new Map(clients.map((client) => [client.clientId, client]));
		return consents.map((c) => ({
			id: c.id,
			userId: c.userId,
			clientId: c.clientId,
			clientName: byId.get(c.clientId)?.name ?? null,
			clientHost: clientHost(c.clientId, byId.get(c.clientId)),
			permissions: known(c.scopes),
			connectedAt: new Date(c.createdAt),
		}));
	}

	/** Sign-in codes given but not used yet; Better Auth keeps them as JSON for two minutes. */
	async function removeCodes(db: Adapter, { userId, clientId }: Connection, orgId: string | null) {
		const rows = await db.findMany<{ id: string; value: string }>({
			model: "verification",
			where: [
				{ field: "value", operator: "contains", value: `"userId":"${userId}"` },
				{ field: "expiresAt", operator: "gt", value: new Date() },
			],
			limit: 1000,
		});
		for (const { id, value } of rows) {
			const code = JSON.parse(value) as {
				type?: string;
				referenceId?: string;
				query?: { client_id?: string };
			};
			const ours =
				code.type === "authorization_code" &&
				code.query?.client_id === clientId &&
				(code.referenceId ?? null) === orgId;
			if (ours) await db.deleteMany({ model: "verification", where: [{ field: "id", value: id }] });
		}
	}

	return {
		async list(orgId, userId) {
			return find((await context()).adapter, [
				{ field: "referenceId", value: orgId },
				{ field: "userId", value: userId },
			]);
		},
		async listOrg(orgId) {
			return find((await context()).adapter, [{ field: "referenceId", value: orgId }]);
		},
		async disconnect({ id, orgId, userId }) {
			const { adapter } = await context();
			const [connection] = await find(adapter, [
				{ field: "id", value: id },
				{ field: "referenceId", value: orgId },
				...(userId ? [{ field: "userId", value: userId }] : []),
			]);
			if (!connection) return null;
			const where = [
				{ field: "clientId", value: connection.clientId },
				{ field: "userId", value: connection.userId },
				{ field: "referenceId", value: orgId },
			];
			const remove = async (db: Adapter) => {
				await removeCodes(db, connection, orgId);
				// the consent goes last: if this fails half-way the connection is still listed, to end again
				for (const model of ["oauthRefreshToken", "oauthAccessToken", "oauthConsent"]) {
					await db.deleteMany({ model, where });
				}
			};
			await (adapter.transaction ? adapter.transaction(remove) : remove(adapter));
			return connection;
		},
		async request(query, principal) {
			const { adapter, secret } = await context();
			if (!(await verifyOAuthQueryParams(query, secret))) return null;
			const params = new URLSearchParams(query);
			const clientId = params.get("client_id") ?? "";
			const client = await adapter.findOne<Client>({
				model: "oauthClient",
				where: [{ field: "clientId", value: clientId }],
			});

			let org: Org | null = null;
			if (orgs.mode === "address") {
				const slug = address.slugOf(oneAddress(params.getAll("resource")) ?? "");
				org = slug ? await findOrg(adapter, slug) : null;
			} else if (orgs.mode === "pick" && principal.orgId) {
				org = await adapter.findOne<Org>({
					model: "organization",
					where: [{ field: "id", value: principal.orgId }],
				});
			}
			if (org && !(await isMember(adapter, principal.userId, org.id))) org = null;
			return {
				clientName: client?.name ?? null,
				clientHost: clientHost(clientId, client),
				redirectHost: hostOf(params.get("redirect_uri")),
				organization: org && { id: org.id, name: org.name },
				permissions: known((params.get("scope") ?? "").split(" ")),
				allowed: orgs.mode === "none" || org !== null,
			};
		},
	};
}
