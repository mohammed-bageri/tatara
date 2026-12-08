import { z } from "@hono/zod-openapi";

const ACTOR_KINDS = ["user", "service", "system"] as const;

export const auditItemSchema = z
	.object({
		id: z.string(),
		actor: z.object({ kind: z.enum(ACTOR_KINDS), id: z.string().nullable() }),
		action: z.string(),
		target: z.object({ kind: z.string(), id: z.string() }).nullable(),
		summary: z.union([z.string(), z.record(z.string(), z.string())]).nullable(),
		meta: z.record(z.string(), z.unknown()),
		at: z.iso.datetime(),
	})
	.openapi("AuditLogEntry");

export const auditActionSchema = z
	.object({
		action: z.string(),
		label: z.string().nullable(),
		description: z.string().nullable(),
		labels: z.record(
			z.string(),
			z.object({ label: z.string(), description: z.string().optional() }),
		),
		target: z.string().nullable(),
	})
	.openapi("AuditAction");

const action = z.string().regex(/^[a-z0-9_.]+\*?$/);

export const auditQuerySchema = z.object({
	actorId: z.string().min(1).optional(),
	actorKind: z.enum(ACTOR_KINDS).optional(),
	/** comma-separated; a trailing `*` matches a prefix */
	action: z
		.string()
		.optional()
		.transform((v) => (v ? v.split(",").filter(Boolean) : undefined))
		.pipe(z.array(action).max(20).optional())
		.openapi({ type: "string", example: "projects.*,authz.role_created" }),
	targetKind: z.string().min(1).optional(),
	targetId: z.string().min(1).optional(),
	from: z.iso.datetime({ offset: true }).optional(),
	to: z.iso.datetime({ offset: true }).optional(),
	cursor: z.string().optional(),
	limit: z.coerce.number().int().positive().max(500).optional().default(50),
});
