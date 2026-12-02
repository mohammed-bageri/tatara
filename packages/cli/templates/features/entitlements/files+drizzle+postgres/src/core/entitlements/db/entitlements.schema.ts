import { boolean, integer, pgTable, primaryKey, text, timestamp, varchar } from "drizzle-orm/pg-core";

const ts = () => timestamp({ withTimezone: true, mode: "date" });

/** What a plan grants per feature or limit; limitValue null = unlimited. */
export const entitlementPlanGrants = pgTable(
	"entitlement_plan_grants",
	{
		plan: varchar({ length: 64 }).notNull(),
		key: varchar({ length: 96 }).notNull(),
		enabled: boolean().notNull().default(true),
		limitValue: integer(),
	},
	(t) => [primaryKey({ columns: [t.plan, t.key] })],
);

/** The plan an org is on, when the app doesn't pass `planOf`. */
export const entitlementOrgPlans = pgTable("entitlement_org_plans", {
	orgId: text().primaryKey(),
	plan: varchar({ length: 64 }).notNull(),
	updatedAt: ts().notNull().defaultNow(),
});

/** Per-org grant, revoke or limit; wins over the plan until expiresAt (null: permanent). */
export const entitlementOverrides = pgTable(
	"entitlement_overrides",
	{
		orgId: text().notNull(),
		key: varchar({ length: 96 }).notNull(),
		enabled: boolean().notNull().default(true),
		limitValue: integer(),
		note: text(),
		expiresAt: ts(),
		createdAt: ts().notNull().defaultNow(),
		updatedAt: ts().notNull().defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.orgId, t.key] })],
);
