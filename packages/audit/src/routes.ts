import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { type AuthEnv, requireAuth } from "@tatara/auth";
import {
	createRouter,
	cursorPageSchema,
	errorResponses,
	type HttpEnv,
	jsonContent,
	success,
	successSchema,
} from "@tatara/http";
import type { MiddlewareHandler } from "hono";
import type { Audit } from "./audit.ts";
import type { AuditRecord } from "./types.ts";
import { auditActionSchema, auditItemSchema, auditQuerySchema } from "./validators.ts";

interface RouterEnv extends HttpEnv {
	Variables: HttpEnv["Variables"] & AuthEnv["Variables"];
}

/** The permission that reads an org's audit log; authz's built-in `admin` holds it. */
export const AUDIT_READ_PERMISSION = "audit_log:read";

export interface AuditRoutesOptions {
	/** refuses callers who may not read the log, e.g. `requirePermission("audit_log:read")` */
	guard: MiddlewareHandler;
	/** the permission `guard` checks, documented as the routes' bearer scope */
	permission?: string;
	/** runs before every route, e.g. the app's `requireOrg()` */
	use?: MiddlewareHandler[];
}

export function auditItem(row: AuditRecord) {
	return {
		id: row.id,
		actor: { kind: row.actorKind, id: row.actorId },
		action: row.action,
		target: row.targetKind && row.targetId ? { kind: row.targetKind, id: row.targetId } : null,
		summary: row.summary,
		meta: row.meta,
		at: row.at.toISOString(),
	};
}

const tags = ["Audit"];

/**
 * The caller's org's audit log and the action catalog. There is no default guard: pass one.
 * Mount with `defineRoutes({ app: "api", basePath: "/audit", router: auditRoutes<AppEnv>(audit, { guard }) })`.
 */
export function auditRoutes<E extends AuthEnv = AuthEnv>(
	// biome-ignore lint/suspicious/noExplicitAny: any app's actions; these routes take them as strings
	audit: Audit<any>,
	options: AuditRoutesOptions,
): OpenAPIHono<E> {
	const router = createRouter<RouterEnv>();
	if (options.use?.length) router.use("*", ...options.use);
	const security = [{ bearerAuth: [options.permission ?? AUDIT_READ_PERMISSION] }];

	router.openapi(
		createRoute({
			method: "get",
			path: "/",
			tags,
			summary: "The org's audit log, newest first",
			// signed in first, so a guard that reads the principal never sees none
			middleware: [requireAuth(), options.guard] as const,
			security,
			request: { query: auditQuerySchema },
			responses: {
				200: jsonContent(cursorPageSchema(auditItemSchema), "Audit log entries"),
				...errorResponses(400, 401, 403),
			},
		}),
		async (c) => {
			const { action, from, to, ...query } = c.req.valid("query");
			const page = await audit.list(audit.orgOf(c), {
				...query,
				...(action && { actions: action }),
				...(from && { from: new Date(from) }),
				...(to && { to: new Date(to) }),
			});
			return c.json(
				{
					success: true as const,
					data: page.items.map(auditItem),
					meta: { nextCursor: page.nextCursor },
				},
				200,
			);
		},
	);

	router.openapi(
		createRoute({
			method: "get",
			path: "/actions",
			tags,
			summary: "Every action the log may contain, with labels",
			middleware: [requireAuth(), options.guard] as const,
			security,
			responses: {
				200: jsonContent(successSchema(z.array(auditActionSchema)), "Audit actions"),
				...errorResponses(401, 403),
			},
		}),
		(c) =>
			c.json(
				success(
					Object.entries(audit.catalog).map(([action, spec]) => ({
						action,
						label: spec.label ?? null,
						description: spec.description ?? null,
						labels: spec.labels ?? {},
						target: spec.target ?? null,
					})),
				),
				200,
			),
	);

	return router as unknown as OpenAPIHono<E>;
}
