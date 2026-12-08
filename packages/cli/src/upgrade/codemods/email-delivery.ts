import { versionOf } from "../../paths.ts";
import type { Codemod } from "../codemods.ts";
import { regenerateNotifier } from "./notification-routes.ts";

/** Files this release adds; written when the app has none at that path. */
const ADDED = [
	"src/core/email/mailer.ts",
	"src/core/email/queue.ts",
	"src/core/email/store.ts",
	"src/core/email/replay.ts",
	"src/core/email/routes/email.routes.ts",
	"src/core/email/schedules/process.ts",
	"src/core/email/db/email.schema.ts",
	"prisma/models/email.prisma",
];

const SERVER = "src/apps/api/server.ts";
const NOTIFIER = "src/modules/notifications/services/notifier.ts";

/** Generated files that change; regenerated only when the app never changed them. */
const CHANGED: Record<string, string> = {
	"src/core/email/send.ts":
		"sendEmail and sendTemplate queue through emailQueue from #core/email/queue (see a new app's send.ts), and it exports sendNotificationEmail",
	[NOTIFIER]:
		'the email sender is `email: { send: sendNotificationEmail }` (import it from "#core/email/send"), so notification emails are queued with their idempotency key, org, language and an unsubscribe link',
	[SERVER]:
		'without the jobs add-on, the api process works the queue: `const emailRunner = runEmailQueue(emailQueue, { logger })` and `onShutdown("email-queue", () => emailRunner.stop(), { phase: "drain" })`',
	"src/core/config/env.ts":
		"add EMAIL_UNSUBSCRIBE_SECRET and MAILGUN_WEBHOOK_SIGNING_KEY as a new app has them",
	".env.example": "add EMAIL_UNSUBSCRIBE_SECRET and MAILGUN_WEBHOOK_SIGNING_KEY",
	".env.test": "add EMAIL_UNSUBSCRIBE_SECRET",
};

/** sendEmail, sendTemplate and notification emails go through the email queue and its tables. */
export const emailDelivery: Codemod = {
	version: "0.25.0",
	id: "email-delivery",
	description:
		"Email goes through the queue: send log, suppressions, unsubscribe links and the Mailgun webhook",
	async run(ctx) {
		const { config } = ctx.project;
		if (!(config.addons as string[]).includes("email")) return;
		await ctx.addDependency("@tatara/email", versionOf("@tatara/email"));
		const manual: string[] = [];
		let tables = false;
		for (const path of ADDED) {
			const next = await ctx.renderCurrent(path);
			if (next === undefined) continue;
			const text = await ctx.read(path).catch(() => undefined);
			if (text === undefined) {
				await ctx.write(path, next);
				tables ||= path.endsWith(".schema.ts") || path.endsWith(".prisma");
			} else if (text !== next && !(await ctx.baseline.isUnchanged(path, text)))
				manual.push(`${path} is the app's own and was kept: compare it with a new app's`);
		}
		// with jobs the email.process schedule works the queue; server.ts gains nothing
		const serverRunsQueue =
			config.database !== "none" && !(config.addons as string[]).includes("jobs");
		for (const [path, what] of Object.entries(CHANGED)) {
			if (path === SERVER && !serverRunsQueue) continue;
			const text = await ctx.read(path).catch(() => undefined);
			if (text === undefined || text === (await ctx.renderCurrent(path))) continue;
			if (!(await ctx.baseline.isUnchanged(path, text)))
				manual.push(`${path} is customised and was kept: ${what}`);
			else if (path === NOTIFIER) await regenerateNotifier(ctx);
			else await ctx.regenerate(path);
		}
		if (tables) {
			manual.push(
				"generate a migration for the email_jobs, email_send_log and email_suppressions tables: `tatara db generate --name email-delivery`",
				"set EMAIL_UNSUBSCRIBE_SECRET (32+ characters) in production; MAILGUN_WEBHOOK_SIGNING_KEY to receive Mailgun bounces and complaints",
			);
		}
		if (manual.length > 0)
			ctx.report.notes.push(
				`Email delivery, by hand:\n${manual.map((m) => `  - ${m}`).join("\n")}`,
			);
	},
};
