import { z } from "@hono/zod-openapi";

const key = z.string().min(1).max(96);
const plan = z.string().min(1).max(64);
const limit = z.number().int().min(0).nullable();

const labels = z.record(
	z.string(),
	z.object({ label: z.string(), description: z.string().optional() }),
);

export const catalogSchema = z
	.object({
		features: z.array(
			z.object({
				key: z.string(),
				label: z.string().nullable(),
				description: z.string().nullable(),
				labels: labels,
				resources: z.array(z.string()),
			}),
		),
		limits: z.array(
			z.object({
				key: z.string(),
				label: z.string().nullable(),
				description: z.string().nullable(),
				labels: labels,
			}),
		),
	})
	.openapi("EntitlementCatalog");

export const myEntitlementsSchema = z
	.object({
		orgId: z.string(),
		plan: z.string().nullable(),
		features: z.array(z.string()),
		limits: z.record(z.string(), limit),
	})
	.openapi("MyEntitlements");

export const grantSchema = z
	.object({ key: z.string(), enabled: z.boolean(), limit })
	.openapi("EntitlementGrant");

export const planSchema = z
	.object({ plan: z.string(), grants: z.array(grantSchema) })
	.openapi("EntitlementPlan");

export const grantInputSchema = z
	.object({ enabled: z.boolean().optional(), limit: limit.optional() })
	.openapi("EntitlementGrantInput");

export const overrideInputSchema = grantInputSchema
	.extend({
		note: z.string().max(1000).nullable().optional(),
		expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
	})
	.openapi("EntitlementOverrideInput");

export const overrideSchema = z
	.object({
		orgId: z.string(),
		key: z.string(),
		enabled: z.boolean(),
		limit,
		note: z.string().nullable(),
		expiresAt: z.string().nullable(),
		createdAt: z.string(),
		updatedAt: z.string(),
	})
	.openapi("EntitlementOverride");

export const orgEntitlementsSchema = z
	.object({
		orgId: z.string(),
		plan: z.string().nullable(),
		entitlements: z.array(
			z.object({
				key: z.string(),
				kind: z.enum(["feature", "limit"]),
				label: z.string().nullable(),
				enabled: z.boolean(),
				limit,
				source: z.enum(["override", "plan", "default"]),
				override: z
					.object({
						enabled: z.boolean(),
						limit,
						note: z.string().nullable(),
						expiresAt: z.string().nullable(),
					})
					.nullable(),
			}),
		),
	})
	.openapi("OrgEntitlements");

export const orgPlanInputSchema = z.object({ plan: plan.nullable() }).openapi("OrgPlanInput");

export const planGrantParams = z.object({ plan, key });
export const orgParams = z.object({ orgId: z.string().min(1) });
export const orgKeyParams = z.object({ orgId: z.string().min(1), key });
