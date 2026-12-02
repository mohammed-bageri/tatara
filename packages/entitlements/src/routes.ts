import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { type AuthEnv, requireAuth } from "@tatara/auth";
import {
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
import type { EntitlementCatalog } from "./catalog.ts";
import type { Entitlements } from "./entitlements.ts";
import type { OverrideRow } from "./types.ts";
import {
	catalogSchema,
	grantInputSchema,
	grantSchema,
	myEntitlementsSchema,
	orgEntitlementsSchema,
	orgKeyParams,
	orgParams,
	orgPlanInputSchema,
	overrideInputSchema,
	overrideSchema,
	planGrantParams,
	planSchema,
} from "./validators.ts";

interface RouterEnv extends HttpEnv {
	Variables: HttpEnv["Variables"] & AuthEnv["Variables"];
}

export interface EntitlementRoutesOptions {
	/** runs before every route, e.g. the app's `requireOrg()`, or the admin app's staff guard */
	use?: MiddlewareHandler[];
}

// biome-ignore lint/suspicious/noExplicitAny: any app's keys; these routes take keys as strings
type AnyEntitlements = Entitlements<any, any>;

const tags = ["Entitlements"];

function catalogJson(catalog: EntitlementCatalog) {
	return {
		features: Object.entries(catalog.features).map(([key, f]) => ({
			key,
			label: f.label ?? null,
			description: f.description ?? null,
			labels: f.labels ?? {},
			resources: [...(f.resources ?? [])],
		})),
		limits: Object.entries(catalog.limits).map(([key, l]) => ({
			key,
			label: l.label ?? null,
			description: l.description ?? null,
			labels: l.labels ?? {},
		})),
	};
}

const toOverride = (o: OverrideRow) => ({
	...o,
	expiresAt: o.expiresAt?.toISOString() ?? null,
	createdAt: o.createdAt.toISOString(),
	updatedAt: o.updatedAt.toISOString(),
});

function catalogRoute(
	router: OpenAPIHono<RouterEnv>,
	ent: AnyEntitlements,
	guard: MiddlewareHandler[],
) {
	router.openapi(
		createRoute({
			method: "get",
			path: "/catalog",
			tags,
			summary: "Every feature and limit the API knows",
			middleware: guard,
			security: [{ bearerAuth: [] }],
			responses: {
				200: jsonContent(successSchema(catalogSchema), "Entitlement catalog"),
				...errorResponses(401),
			},
		}),
		(c) => c.json(success(catalogJson(ent.catalog)), 200),
	);
}

/**
 * The caller's view: the catalog and what their org has (for navigation and upgrade prompts).
 * Mount with `defineRoutes({ app: "api", basePath: "/entitlements", router: entitlementRoutes<AppEnv>(entitlements) })`.
 */
export function entitlementRoutes<E extends AuthEnv = AuthEnv>(
	ent: AnyEntitlements,
	options: EntitlementRoutesOptions = {},
): OpenAPIHono<E> {
	const router = createRouter<RouterEnv>();
	if (options.use?.length) router.use("*", ...options.use);
	catalogRoute(router, ent, [requireAuth()]);

	router.openapi(
		createRoute({
			method: "get",
			path: "/me",
			tags,
			summary: "The features and limits of the caller's org",
			middleware: [requireAuth()] as const,
			security: [{ bearerAuth: [] }],
			responses: {
				200: jsonContent(successSchema(myEntitlementsSchema), "Effective entitlements"),
				...errorResponses(400, 401),
			},
		}),
		async (c) => {
			const { orgId, plan, features, limits } = await ent.effective(ent.orgOf(c));
			return c.json(success({ orgId, plan, features, limits }), 200);
		},
	);
	return router as unknown as OpenAPIHono<E>;
}

/**
 * Control-plane routes: plan grants, an org's plan and its overrides, for any org. They have no
 * guard of their own: mount them on the admin app, or pass one in `use`.
 */
export function entitlementAdminRoutes<E extends AuthEnv = AuthEnv>(
	ent: AnyEntitlements,
	options: EntitlementRoutesOptions = {},
): OpenAPIHono<E> {
	const router = createRouter<RouterEnv>();
	if (options.use?.length) router.use("*", ...options.use);
	catalogRoute(router, ent, []);
	const security = [{ bearerAuth: [] }];

	router.openapi(
		createRoute({
			method: "get",
			path: "/plans",
			tags,
			summary: "Every plan with its grants",
			security,
			responses: {
				200: jsonContent(successSchema(z.array(planSchema)), "Plans"),
				...errorResponses(401, 403),
			},
		}),
		async (c) => c.json(success(await ent.listPlans()), 200),
	);

	router.openapi(
		createRoute({
			method: "put",
			path: "/plans/{plan}/grants/{key}",
			tags,
			summary: "Set what a plan grants for one feature or limit",
			security,
			request: { params: planGrantParams, body: jsonBody(grantInputSchema, "The grant") },
			responses: {
				200: jsonContent(successSchema(grantSchema), "The grant"),
				...errorResponses(400, 401, 403),
			},
		}),
		async (c) => {
			const { plan, key } = c.req.valid("param");
			return c.json(success(await ent.setPlanGrant(plan, { key, ...c.req.valid("json") })), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "delete",
			path: "/plans/{plan}/grants/{key}",
			tags,
			summary: "Remove a plan's grant",
			security,
			request: { params: planGrantParams },
			responses: { 204: { description: "Removed" }, ...errorResponses(401, 403, 404) },
		}),
		async (c) => {
			const { plan, key } = c.req.valid("param");
			if (!(await ent.removePlanGrant(plan, key))) throw new NotFoundError("Grant not found");
			return c.body(null, 204);
		},
	);

	router.openapi(
		createRoute({
			method: "get",
			path: "/orgs/{orgId}",
			tags,
			summary: "What an org gets, key by key, and where it comes from",
			security,
			request: { params: orgParams },
			responses: {
				200: jsonContent(successSchema(orgEntitlementsSchema), "The org's entitlements"),
				...errorResponses(401, 403),
			},
		}),
		async (c) => {
			const view = await ent.describe(c.req.valid("param").orgId);
			return c.json(
				success({
					...view,
					entitlements: view.entitlements.map((e) => ({
						...e,
						override: e.override
							? { ...e.override, expiresAt: e.override.expiresAt?.toISOString() ?? null }
							: null,
					})),
				}),
				200,
			);
		},
	);

	router.openapi(
		createRoute({
			method: "put",
			path: "/orgs/{orgId}/plan",
			tags,
			summary: "Put an org on a plan (null: none)",
			security,
			request: { params: orgParams, body: jsonBody(orgPlanInputSchema, "The plan") },
			responses: {
				200: jsonContent(successSchema(orgPlanInputSchema), "The org's plan"),
				...errorResponses(400, 401, 403),
			},
		}),
		async (c) => {
			const { plan } = c.req.valid("json");
			await ent.setOrgPlan(c.req.valid("param").orgId, plan);
			return c.json(success({ plan }), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "get",
			path: "/orgs/{orgId}/overrides",
			tags,
			summary: "The org's overrides, expired ones too",
			security,
			request: { params: orgParams },
			responses: {
				200: jsonContent(successSchema(z.array(overrideSchema)), "Overrides"),
				...errorResponses(401, 403),
			},
		}),
		async (c) =>
			c.json(success((await ent.listOverrides(c.req.valid("param").orgId)).map(toOverride)), 200),
	);

	router.openapi(
		createRoute({
			method: "put",
			path: "/orgs/{orgId}/overrides/{key}",
			tags,
			summary: "Grant, revoke or change a limit for one org",
			security,
			request: { params: orgKeyParams, body: jsonBody(overrideInputSchema, "The override") },
			responses: {
				200: jsonContent(successSchema(overrideSchema), "The override"),
				...errorResponses(400, 401, 403),
			},
		}),
		async (c) => {
			const { orgId, key } = c.req.valid("param");
			const { expiresAt, ...input } = c.req.valid("json");
			const row = await ent.setOverride(orgId, {
				key,
				...input,
				expiresAt: expiresAt ? new Date(expiresAt) : null,
			});
			return c.json(success(toOverride(row)), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "delete",
			path: "/orgs/{orgId}/overrides/{key}",
			tags,
			summary: "Remove an org's override",
			security,
			request: { params: orgKeyParams },
			responses: { 204: { description: "Removed" }, ...errorResponses(401, 403, 404) },
		}),
		async (c) => {
			const { orgId, key } = c.req.valid("param");
			if (!(await ent.removeOverride(orgId, key))) throw new NotFoundError("Override not found");
			return c.body(null, 204);
		},
	);
	return router as unknown as OpenAPIHono<E>;
}
