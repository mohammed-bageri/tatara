/** Which organisation a connection is for, and the address it uses. */
import { getOAuthProviderState } from "@better-auth/oauth-provider";

/**
 * - `none`: one address, no organisations
 * - `pick`: one address; the person picks the organisation while connecting
 * - `address`: each organisation has its own address, `/c/<slug>/mcp`
 */
export interface McpOrgs {
	mode: "none" | "pick" | "address";
}

/** Any Better Auth instance made with the options of `mcpAuth`. */
export interface McpAuthInstance {
	handler(request: Request): Promise<Response>;
	options: object;
	$context: Promise<object>;
}

/** The parts of better-auth's database adapter this package uses. */
export interface Adapter {
	findOne<T>(q: { model: string; where: Where[] }): Promise<T | null>;
	findMany<T>(q: {
		model: string;
		where: Where[];
		limit?: number;
		sortBy?: { field: string; direction: "asc" | "desc" };
	}): Promise<T[]>;
	create<T extends Record<string, unknown>>(q: {
		model: string;
		data: T;
		forceAllowId?: boolean;
	}): Promise<unknown>;
	update<T>(q: {
		model: string;
		where: Where[];
		update: Record<string, unknown>;
	}): Promise<T | null>;
	deleteMany(q: { model: string; where: Where[] }): Promise<number>;
	transaction?<T>(run: (adapter: Adapter) => Promise<T>): Promise<T>;
}
export interface Where {
	field: string;
	value: string | string[] | Date | null;
	operator?: "in" | "contains" | "gt";
}

export interface Org {
	id: string;
	name: string;
	slug: string;
}

const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export function addresses(appUrl: string) {
	const origin = appUrl.replace(/\/+$/, "");
	const prefix = `${origin}/c/`;
	return {
		one: `${origin}/mcp`,
		of: (slug: string) => `${prefix}${slug}/mcp`,
		slugOf(address: string): string | null {
			if (!address.startsWith(prefix) || !address.endsWith("/mcp")) return null;
			const slug = address.slice(prefix.length, -"/mcp".length);
			return SLUG.test(slug) ? slug : null;
		},
	};
}

export const findOrg = (adapter: Adapter, slug: string): Promise<Org | null> =>
	SLUG.test(slug)
		? adapter.findOne<Org>({ model: "organization", where: [{ field: "slug", value: slug }] })
		: Promise.resolve(null);

export async function isMember(adapter: Adapter, userId: string, orgId: string): Promise<boolean> {
	const where = [
		{ field: "organizationId", value: orgId },
		{ field: "userId", value: userId },
	];
	return Boolean(await adapter.findOne({ model: "member", where }));
}

/** The one address a sign-in is for; null when it names none or several. */
export function oneAddress(resources: readonly string[] | undefined): string | null {
	return resources?.length === 1 ? (resources[0] ?? null) : null;
}

/** The address in the sign-in request being handled. Better Auth has checked its signature. */
export async function requestedAddress(): Promise<string | null> {
	const state = await getOAuthProviderState();
	return oneAddress(new URLSearchParams(state?.query ?? "").getAll("resource"));
}
export async function requestedClient(): Promise<string | null> {
	const state = await getOAuthProviderState();
	return new URLSearchParams(state?.query ?? "").get("client_id");
}
