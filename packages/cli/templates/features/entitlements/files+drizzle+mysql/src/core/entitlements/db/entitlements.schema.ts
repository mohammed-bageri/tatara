import { boolean, int, mysqlTable, primaryKey, text, timestamp, varchar } from "drizzle-orm/mysql-core";

const ts = () => timestamp({ fsp: 3, mode: "date" });
const ref = () => varchar({ length: 255 });

/** What a plan grants per feature or limit; limitValue null = unlimited. */
export const entitlementPlanGrants = mysqlTable(
	"entitlement_plan_grants",
	{
		plan: varchar({ length: 64 }).notNull(),
		key: varchar({ length: 96 }).notNull(),
		enabled: boolean().notNull().default(true),
		limitValue: int(),
	},
	(t) => [primaryKey({ columns: [t.plan, t.key] })],
);

/** The plan an org is on, when the app doesn't pass `planOf`. */
export const entitlementOrgPlans = mysqlTable("entitlement_org_plans", {
	orgId: ref().primaryKey(),
	plan: varchar({ length: 64 }).notNull(),
	updatedAt: ts().notNull().defaultNow(),
});

/** Per-org grant, revoke or limit; wins over the plan until expiresAt (null: permanent). */
export const entitlementOverrides = mysqlTable(
	"entitlement_overrides",
	{
		orgId: ref().notNull(),
		key: varchar({ length: 96 }).notNull(),
		enabled: boolean().notNull().default(true),
		limitValue: int(),
		note: text(),
		expiresAt: ts(),
		createdAt: ts().notNull().defaultNow(),
		updatedAt: ts().notNull().defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.orgId, t.key] })],
);
