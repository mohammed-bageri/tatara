import { index, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";

export const __namePluralCamel__ = mysqlTable(
	"__namePluralSnake__",
	{
		id: varchar({ length: 36 }).primaryKey(),
		/** the organization that owns the row: every query filters by it */
		orgId: varchar({ length: 255 }).notNull(),
		name: varchar({ length: 200 }).notNull(),
		description: text(),
		createdAt: timestamp({ fsp: 3, mode: "date" }).notNull().defaultNow(),
		updatedAt: timestamp({ fsp: 3, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [index("__namePluralSnake___org_id_idx").on(table.orgId)],
);
