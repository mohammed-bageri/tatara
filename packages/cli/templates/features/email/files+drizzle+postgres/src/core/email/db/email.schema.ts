import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, varchar } from "drizzle-orm/pg-core";

// milliseconds: a worker's lease is compared to the Date it holds
const ts = () => timestamp({ withTimezone: true, mode: "date", precision: 3 });

/** The send queue: one row per email, unique per idempotency key. */
export const emailJobs = pgTable(
	"email_jobs",
	{
		id: varchar({ length: 36 }).primaryKey(),
		orgId: varchar({ length: 255 }).notNull(),
		templateKey: varchar({ length: 255 }).notNull(),
		recipient: varchar({ length: 320 }).notNull(),
		variables: jsonb().$type<Record<string, unknown>>().notNull(),
		idempotencyKey: varchar({ length: 255 }).notNull().unique(),
		subjectOverride: text(),
		status: varchar({ length: 16 }).$type<"pending" | "held" | "processing" | "sent" | "failed" | "cancelled">().notNull(),
		attempts: integer().notNull().default(0),
		maxAttempts: integer().notNull().default(5),
		scheduledFor: ts().notNull(),
		nextAttemptAt: ts().notNull(),
		lastError: text(),
		entityType: varchar({ length: 64 }),
		entityId: varchar({ length: 255 }),
		language: varchar({ length: 35 }).notNull(),
		replyTo: varchar({ length: 320 }),
		unsubscribeLink: boolean().notNull().default(false),
		createdAt: ts().notNull(),
		updatedAt: ts().notNull(),
		processedAt: ts(),
		claimedUntil: ts(),
	},
	(t) => [index("email_jobs_due").on(t.status, t.nextAttemptAt), index("email_jobs_entity").on(t.entityType, t.entityId)],
);

/** Every send and final failure, with the provider's message id its webhooks refer to. */
export const emailSendLog = pgTable(
	"email_send_log",
	{
		id: varchar({ length: 36 }).primaryKey(),
		orgId: varchar({ length: 255 }).notNull(),
		jobId: varchar({ length: 36 }),
		templateKey: varchar({ length: 255 }).notNull(),
		recipient: varchar({ length: 320 }).notNull(),
		subject: text().notNull(),
		status: varchar({ length: 16 }).$type<"sent" | "failed">().notNull(),
		providerMessageId: varchar({ length: 255 }),
		variablesHash: varchar({ length: 64 }).notNull(),
		errorMessage: text(),
		sentAt: ts().notNull(),
	},
	(t) => [index("email_send_log_message").on(t.providerMessageId), index("email_send_log_job").on(t.jobId)],
);

/** Addresses that get no email, per org, by sha256 of the address (it can outlive an erased person). */
export const emailSuppressions = pgTable(
	"email_suppressions",
	{
		orgId: varchar({ length: 255 }).notNull(),
		hash: varchar({ length: 64 }).notNull(),
		reason: varchar({ length: 16 }).$type<"unsubscribed" | "bounced" | "complained">().notNull(),
		sourceJobId: varchar({ length: 36 }),
		createdAt: ts().notNull(),
		updatedAt: ts().notNull(),
	},
	(t) => [primaryKey({ columns: [t.orgId, t.hash] })],
);
