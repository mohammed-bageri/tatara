import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
	BusinessRuleError,
	createRouter,
	errorResponses,
	ForbiddenError,
	type HttpEnv,
	jsonBody,
	jsonContent,
	NotFoundError,
	success,
	successSchema,
} from "@tatara/http";
import type { Context, MiddlewareHandler } from "hono";
import {
	type AuthEnv,
	currentPrincipal,
	type Principal,
	type PrincipalResolver,
} from "./principal.ts";

/** One stored key. Only `hash` identifies the secret; `start` is its public part, for lists. */
export interface ApiKeyRow {
	id: string;
	orgId: string;
	name: string;
	/** `<prefix>_<id>`, shown in lists so people can tell keys apart */
	start: string;
	/** sha256 of the secret, hex */
	hash: string;
	/** permission keys the key may use, e.g. "note:read" */
	scopes: string[];
	createdBy: string;
	createdAt: Date;
	lastUsedAt: Date | null;
	expiresAt: Date | null;
	revokedAt: Date | null;
}

/** Where keys live: the app's `api_keys` table (Drizzle or Prisma). */
export interface ApiKeyStore {
	insert(row: ApiKeyRow): Promise<void>;
	find(id: string): Promise<ApiKeyRow | null>;
	/** the org's keys, newest first, revoked ones included */
	list(orgId: string): Promise<ApiKeyRow[]>;
	/** sets revokedAt once; false when the org has no such live key */
	revoke(orgId: string, id: string, at: Date): Promise<boolean>;
	touch(id: string, at: Date): Promise<void>;
}

export interface ApiKeysOptions {
	store: ApiKeyStore;
	/** lowercase letters and digits starting every key, so leaked keys are easy to scan for; default "tk" */
	prefix?: string;
	/** how often `lastUsedAt` is written for a key in use (default 60 s): not once per request */
	touchEveryMs?: number;
	/** a failed `lastUsedAt` write; the request goes on */
	onTouchError?: (error: unknown) => void;
}

export interface CreateApiKeyInput {
	orgId: string;
	name: string;
	scopes: string[];
	createdBy: string;
	expiresAt?: Date | null;
}

/** A key as lists show it: everything but the hash. */
export type ApiKeyView = Omit<ApiKeyRow, "hash">;

const ID_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const randomId = (length: number) => {
	const bytes = randomBytes(length);
	return Array.from(bytes, (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("");
};
const hashSecret = (id: string, secret: string) =>
	createHash("sha256").update(`${id}.${secret}`).digest("hex");
const view = ({ hash: _hash, ...rest }: ApiKeyRow): ApiKeyView => rest;

/**
 * Org-bound API keys: `<prefix>_<id>_<secret>`, of which only a hash is stored. A key acts as a
 * `kind: "service"` principal in its org, limited to its `scopes` (authz grants it nothing else).
 */
export function createApiKeys(options: ApiKeysOptions) {
	const prefix = options.prefix ?? "tk";
	if (!/^[a-z][a-z0-9]{0,15}$/.test(prefix))
		throw new Error(`API key prefix "${prefix}" must be lowercase letters and digits`);
	const touchEveryMs = options.touchEveryMs ?? 60_000;
	const pattern = new RegExp(`^${prefix}_([a-z2-9]{16})_([A-Za-z0-9_-]{43})$`);
	const { store } = options;

	/** Stores a new key; `key` is the only time the secret is seen. */
	async function create(input: CreateApiKeyInput): Promise<{ key: string; apiKey: ApiKeyView }> {
		const id = randomId(16);
		const secret = randomBytes(32).toString("base64url");
		const row: ApiKeyRow = {
			id,
			orgId: input.orgId,
			name: input.name,
			start: `${prefix}_${id}`,
			hash: hashSecret(id, secret),
			scopes: [...new Set(input.scopes)],
			createdBy: input.createdBy,
			createdAt: new Date(),
			lastUsedAt: null,
			expiresAt: input.expiresAt ?? null,
			revokedAt: null,
		};
		await store.insert(row);
		return { key: `${row.start}_${secret}`, apiKey: view(row) };
	}

	/** The live key `raw` names, or null (unknown, wrong secret, revoked, expired). */
	async function verify(raw: string | undefined, now = new Date()): Promise<ApiKeyRow | null> {
		const match = raw ? pattern.exec(raw.trim()) : null;
		if (!match) return null;
		const [, id = "", secret = ""] = match;
		const row = await store.find(id);
		if (!row) return null;
		const expected = Buffer.from(row.hash, "hex");
		const given = Buffer.from(hashSecret(id, secret), "hex");
		if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
		if (row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= now.getTime())) return null;
		if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= touchEveryMs)
			store.touch(id, now).catch((error) => options.onTouchError?.(error));
		return row;
	}

	/** The key's principal: kind "service", in the key's org, limited to its scopes. */
	function principalOf(row: ApiKeyRow): Principal {
		return {
			userId: `api-key:${row.id}`,
			orgId: row.orgId,
			orgRole: null,
			orgs: [row.orgId],
			roles: [],
			kind: "service",
			scopes: row.scopes,
			claims: { apiKeyId: row.id, name: row.name, createdBy: row.createdBy },
		};
	}

	/** Reads `x-api-key` or `Authorization: Bearer <key>`; other credentials are left to other resolvers. */
	const resolver: PrincipalResolver = async (c: Context) => {
		const bearer = c.req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
		const raw =
			c.req.header("x-api-key") ?? (bearer?.startsWith(`${prefix}_`) ? bearer : undefined);
		const row = await verify(raw);
		return row ? principalOf(row) : null;
	};

	return {
		prefix,
		create,
		verify,
		principalOf,
		resolver,
		list: async (orgId: string) => (await store.list(orgId)).map(view),
		revoke: (orgId: string, id: string) => store.revoke(orgId, id, new Date()),
	};
}

export type ApiKeys = ReturnType<typeof createApiKeys>;

export interface ApiKeyRoutesOptions {
	/** runs before every route, e.g. `requireOrg()` */
	use?: MiddlewareHandler[];
	/** guards listing keys and, with `manage`, creating and revoking them */
	read: MiddlewareHandler;
	manage: MiddlewareHandler;
	/** the org the caller acts in, e.g. authz's `orgOf` */
	orgOf: (principal: Principal) => string;
	/**
	 * The requested scopes the caller may not hand out (unknown permissions, ones the caller lacks,
	 * permissions about access itself); any refuses the key with 400 INVALID_SCOPES.
	 */
	refusedScopes: (principal: Principal, scopes: string[]) => Promise<string[]> | string[];
	/** a key never outlives this many days (default 365) */
	maxDays?: number;
}

const keySchema = z
	.object({
		id: z.string(),
		name: z.string(),
		start: z.string(),
		scopes: z.array(z.string()),
		createdBy: z.string(),
		createdAt: z.string(),
		lastUsedAt: z.string().nullable(),
		expiresAt: z.string().nullable(),
		revokedAt: z.string().nullable(),
	})
	.openapi("ApiKey");

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const toJson = (k: ApiKeyView) => ({
	id: k.id,
	name: k.name,
	start: k.start,
	scopes: k.scopes,
	createdBy: k.createdBy,
	createdAt: k.createdAt.toISOString(),
	lastUsedAt: iso(k.lastUsedAt),
	expiresAt: iso(k.expiresAt),
	revokedAt: iso(k.revokedAt),
});

interface RouterEnv extends HttpEnv {
	Variables: HttpEnv["Variables"] & AuthEnv["Variables"];
}

/**
 * GET / (list), POST / (create; the key is in the response once) and DELETE /{id} (revoke).
 * Mount under `/api-keys`.
 */
export function apiKeyRoutes<E extends AuthEnv = AuthEnv>(
	keys: ApiKeys,
	options: ApiKeyRoutesOptions,
): OpenAPIHono<E> {
	const router = createRouter<RouterEnv>();
	if (options.use?.length) router.use("*", ...options.use);
	const tags = ["API keys"];
	const maxDays = options.maxDays ?? 365;

	router.openapi(
		createRoute({
			method: "get",
			path: "/",
			tags,
			summary: "The org's API keys",
			middleware: [options.read] as const,
			security: [{ bearerAuth: [] }],
			responses: {
				200: jsonContent(successSchema(z.array(keySchema)), "API keys"),
				...errorResponses(401, 403),
			},
		}),
		async (c) => {
			const orgId = options.orgOf(currentPrincipal(c));
			return c.json(success((await keys.list(orgId)).map(toJson)), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "post",
			path: "/",
			tags,
			summary: "Create an API key (its secret is shown only in this response)",
			middleware: [options.manage] as const,
			security: [{ bearerAuth: [] }],
			request: {
				body: jsonBody(
					z.object({
						name: z.string().trim().min(1).max(120),
						scopes: z.array(z.string().min(1).max(128)).min(1).max(100),
						expiresInDays: z.number().int().min(1).max(maxDays).optional(),
					}),
					"The key",
				),
			},
			responses: {
				201: jsonContent(
					successSchema(z.object({ key: z.string(), apiKey: keySchema })),
					"The key; store it now",
				),
				...errorResponses(400, 401, 403),
			},
		}),
		async (c) => {
			const principal = currentPrincipal(c);
			if (principal.kind === "service")
				throw new ForbiddenError("API keys are created by people, not by other keys");
			const body = c.req.valid("json");
			const refused = await options.refusedScopes(principal, body.scopes);
			if (refused.length > 0)
				throw new BusinessRuleError("INVALID_SCOPES", "These scopes can't be given to a key", {
					scopes: refused,
				});
			const days = body.expiresInDays ?? maxDays;
			const created = await keys.create({
				orgId: options.orgOf(principal),
				name: body.name,
				scopes: body.scopes,
				createdBy: principal.userId,
				expiresAt: new Date(Date.now() + days * 86_400_000),
			});
			return c.json(success({ key: created.key, apiKey: toJson(created.apiKey) }), 201);
		},
	);

	router.openapi(
		createRoute({
			method: "delete",
			path: "/{id}",
			tags,
			summary: "Revoke an API key",
			middleware: [options.manage] as const,
			security: [{ bearerAuth: [] }],
			request: { params: z.object({ id: z.string().min(1).max(64) }) },
			responses: {
				200: jsonContent(successSchema(z.object({ revoked: z.literal(true) })), "Revoked"),
				...errorResponses(401, 403, 404),
			},
		}),
		async (c) => {
			const orgId = options.orgOf(currentPrincipal(c));
			if (!(await keys.revoke(orgId, c.req.valid("param").id)))
				throw new NotFoundError("API key not found");
			return c.json(success({ revoked: true as const }), 200);
		},
	);

	return router as unknown as OpenAPIHono<E>;
}

/** An in-memory ApiKeyStore, for tests. */
export function memoryApiKeyStore(): ApiKeyStore & { rows: Map<string, ApiKeyRow> } {
	const rows = new Map<string, ApiKeyRow>();
	return {
		rows,
		async insert(row) {
			rows.set(row.id, { ...row });
		},
		async find(id) {
			const row = rows.get(id);
			return row ? { ...row } : null;
		},
		async list(orgId) {
			return [...rows.values()]
				.filter((r) => r.orgId === orgId)
				.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
		},
		async revoke(orgId, id, at) {
			const row = rows.get(id);
			if (!row || row.orgId !== orgId || row.revokedAt) return false;
			row.revokedAt = at;
			return true;
		},
		async touch(id, at) {
			const row = rows.get(id);
			if (row) row.lastUsedAt = at;
		},
	};
}
