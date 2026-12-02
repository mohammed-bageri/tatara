import { index, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";

const ts = () => timestamp({ withTimezone: true, mode: "date" });

/** Only `hash` identifies a key's secret; `start` (`tk_<id>`) is shown in lists. */
export const apiKeys = pgTable(
	"api_keys",
	{
		id: varchar({ length: 32 }).primaryKey(),
		orgId: varchar({ length: 64 }).notNull(),
		name: varchar({ length: 120 }).notNull(),
		start: varchar({ length: 64 }).notNull(),
		hash: varchar({ length: 64 }).notNull(),
		/** JSON array of permission keys */
		scopes: text().notNull(),
		createdBy: varchar({ length: 64 }).notNull(),
		createdAt: ts().notNull().defaultNow(),
		lastUsedAt: ts(),
		expiresAt: ts(),
		revokedAt: ts(),
	},
	(t) => [index("api_keys_org").on(t.orgId)],
);
