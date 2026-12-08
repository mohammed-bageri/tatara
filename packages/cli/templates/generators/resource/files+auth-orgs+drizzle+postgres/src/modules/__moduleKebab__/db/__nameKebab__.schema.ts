import { index, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

export const __namePluralCamel__ = pgTable(
	"__namePluralSnake__",
	{
		id: uuid().primaryKey(),
		/** the organization that owns the row: every query filters by it */
		orgId: text().notNull(),
		name: varchar({ length: 200 }).notNull(),
		description: text(),
		createdAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
		updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [index("__namePluralSnake___org_id_idx").on(table.orgId)],
);
