/** Routes for the permission page and the "connected apps" pages. */
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { type AuthEnv, currentOrgId, currentPrincipal, type Principal } from "@tatara/auth";
import {
	BusinessRuleError,
	createRouter,
	errorResponses,
	type HttpEnv,
	jsonBody,
	jsonContent,
	NotFoundError,
	success,
	successSchema,
} from "@tatara/http";
import type { MiddlewareHandler } from "hono";
import type { Connection, Connections } from "./connections.ts";

export interface ConnectionRoutesOptions {
	/** What signs the caller in, e.g. `[attachPrincipal, requireAuth()]` */
	use?: MiddlewareHandler[];
	/** What sets the organisation, e.g. `requireOrg()`; leave out in apps without organisations */
	org?: MiddlewareHandler;
	/** Guards the organisation's list, e.g. `can("mcp_connection:manage")`; without it there is none */
	manage?: MiddlewareHandler;
	onDisconnect?(connection: Connection, by: Principal): Promise<void>;
}

const connectionSchema = z.object({
	id: z.string(),
	userId: z.string(),
	clientId: z.string(),
	clientName: z.string().nullable(),
	clientHost: z.string().nullable(),
	permissions: z.array(z.string()),
	connectedAt: z.iso.datetime(),
});
const requestSchema = z.object({
	clientName: z.string().nullable(),
	clientHost: z.string().nullable(),
	redirectHost: z.string().nullable(),
	organization: z.object({ id: z.string(), name: z.string() }).nullable(),
	permissions: z.array(z.string()),
	allowed: z.boolean(),
});
const toJson = (c: Connection) => ({ ...c, connectedAt: c.connectedAt.toISOString() });

export function connectionRoutes<E extends AuthEnv = AuthEnv>(
	connections: Connections,
	options: ConnectionRoutesOptions = {},
): OpenAPIHono<E> {
	const router = createRouter<HttpEnv & AuthEnv>();
	if (options.use?.length) router.use("*", ...options.use);
	const tags = ["Connected apps"];
	const security = [{ bearerAuth: [] }];
	const pass: MiddlewareHandler = (_, next) => next();
	const inOrg = [options.org ?? pass];
	const params = z.object({ id: z.string().min(1).max(255) });

	async function end(target: Parameters<Connections["disconnect"]>[0], by: Principal) {
		const ended = await connections.disconnect(target);
		if (!ended) throw new NotFoundError("Connected app");
		await options.onDisconnect?.(ended, by);
	}

	router.openapi(
		createRoute({
			method: "post",
			path: "/request",
			tags,
			summary: "What the sign-in on the permission page is for",
			security,
			request: {
				body: jsonBody(
					z.object({ oauth_query: z.string().min(1).max(20_000) }),
					"The page's query string, as it is",
				),
			},
			responses: {
				200: jsonContent(successSchema(requestSchema), "The request"),
				...errorResponses(400, 401),
			},
		}),
		async (c) => {
			const { oauth_query } = c.req.valid("json");
			const request = await connections.request(oauth_query, currentPrincipal(c));
			if (!request) {
				throw new BusinessRuleError("INVALID_LINK", "This link has ended. Connect the app again.");
			}
			return c.json(success(request), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "get",
			path: "/",
			tags,
			summary: "The caller's connected apps in this organization",
			middleware: inOrg,
			security,
			responses: {
				200: jsonContent(successSchema(z.array(connectionSchema)), "Connected apps"),
				...errorResponses(401, 403),
			},
		}),
		async (c) => {
			const { orgId, userId } = currentPrincipal(c);
			return c.json(success((await connections.list(orgId, userId)).map(toJson)), 200);
		},
	);

	if (options.manage) {
		const managed = [...inOrg, options.manage];
		router.openapi(
			createRoute({
				method: "get",
				path: "/org",
				tags,
				summary: "Everyone's connected apps in this organization",
				middleware: managed,
				security,
				responses: {
					200: jsonContent(successSchema(z.array(connectionSchema)), "Connected apps"),
					...errorResponses(401, 403),
				},
			}),
			async (c) => c.json(success((await connections.listOrg(currentOrgId(c))).map(toJson)), 200),
		);
		router.openapi(
			createRoute({
				method: "delete",
				path: "/org/{id}",
				tags,
				summary: "Disconnect anyone's app in this organization",
				middleware: managed,
				security,
				request: { params },
				responses: { 204: { description: "Disconnected" }, ...errorResponses(401, 403, 404) },
			}),
			async (c) => {
				const { id } = c.req.valid("param");
				await end({ id, orgId: currentOrgId(c) }, currentPrincipal(c));
				return c.body(null, 204);
			},
		);
	}

	router.openapi(
		createRoute({
			method: "delete",
			path: "/{id}",
			tags,
			summary: "Disconnect one of the caller's apps",
			middleware: inOrg,
			security,
			request: { params },
			responses: { 204: { description: "Disconnected" }, ...errorResponses(401, 403, 404) },
		}),
		async (c) => {
			const { orgId, userId } = currentPrincipal(c);
			await end({ id: c.req.valid("param").id, orgId, userId }, currentPrincipal(c));
			return c.body(null, 204);
		},
	);

	return router as unknown as OpenAPIHono<E>;
}
