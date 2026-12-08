import {
	boolean,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	varchar,
} from "drizzle-orm/pg-core";

// milliseconds, like the Date a cursor carries: finer and rows would fall between pages
const ts = () => timestamp({ withTimezone: true, mode: "date", precision: 3 });

/** One row per user per notification; `in_app` false rows only record what was sent. */
export const notifications = pgTable(
	"notifications",
	{
		id: varchar({ length: 36 }).primaryKey(),
		orgId: varchar({ length: 255 }).notNull(),
		userId: varchar({ length: 255 }).notNull(),
		name: varchar({ length: 255 }).notNull(),
		title: text().notNull(),
		body: text(),
		url: text(),
		// keys and params, translated when the inbox is read (title is "" when only keys are given)
		titleKey: varchar({ length: 255 }),
		bodyKey: varchar({ length: 255 }),
		params: jsonb().$type<Record<string, string>>(),
		inApp: boolean().notNull().default(true),
		idempotencyKey: varchar({ length: 255 }).notNull().unique(),
		// each channel is taken once, by a conditional update on its column
		sentInApp: boolean().notNull().default(false),
		sentEmail: boolean().notNull().default(false),
		sentSms: boolean().notNull().default(false),
		sentPush: boolean().notNull().default(false),
		// at-least-once channels: sent* marks them pending, delivered* once they went out
		deliveredInApp: boolean().notNull().default(false),
		deliveredEmail: boolean().notNull().default(false),
		deliveredSms: boolean().notNull().default(false),
		deliveredPush: boolean().notNull().default(false),
		readAt: ts(),
		createdAt: ts().notNull().defaultNow(),
	},
	(t) => [index("notifications_inbox").on(t.orgId, t.userId, t.createdAt)],
);

/** Devices that receive push, by FCM token. */
export const pushTokens = pgTable(
	"push_tokens",
	{
		token: varchar({ length: 512 }).primaryKey(),
		userId: varchar({ length: 255 }).notNull(),
		device: varchar({ length: 255 }),
		createdAt: ts().notNull().defaultNow(),
		lastSeenAt: ts().notNull().defaultNow(),
	},
	(t) => [index("push_tokens_user").on(t.userId)],
);

/** One user's notification preferences in one org; no row means the defaults. */
export const notificationPreferences = pgTable(
	"notification_preferences",
	{
		orgId: varchar({ length: 255 }).notNull(),
		userId: varchar({ length: 255 }).notNull(),
		// category → channel → on/off; a channel not listed keeps the category's default
		channels: jsonb().$type<Record<string, Record<string, boolean>>>().notNull(),
		// "HH:MM" in timezone; both null when there are no quiet hours
		quietStart: varchar({ length: 5 }),
		quietEnd: varchar({ length: 5 }),
		timezone: varchar({ length: 64 }).notNull(),
		digest: varchar({ length: 16 }).$type<"off" | "hourly" | "daily">().notNull(),
		digestHour: integer().notNull(),
		updatedAt: ts().notNull().defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

/** Channels held back by quiet hours or for a digest, until release_at. */
export const deferredNotifications = pgTable(
	"deferred_notifications",
	{
		id: varchar({ length: 36 }).primaryKey(),
		orgId: varchar({ length: 255 }).notNull(),
		userId: varchar({ length: 255 }).notNull(),
		notification: varchar({ length: 255 }).notNull(),
		channel: varchar({ length: 16 }).$type<"in-app" | "email" | "sms" | "push">().notNull(),
		data: jsonb(),
		// the delivery's idempotency key: one deferral per key and channel
		key: varchar("idempotency_key", { length: 255 }).notNull(),
		digest: boolean().notNull(),
		releaseAt: ts().notNull(),
		createdAt: ts().notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("deferred_notifications_key").on(t.key, t.channel),
		index("deferred_notifications_due").on(t.releaseAt),
	],
);
