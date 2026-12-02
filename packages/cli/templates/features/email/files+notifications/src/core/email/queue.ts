import {
	createEmailQueue,
	createSuppressionList,
	createUnsubscribeTokens,
	definitionRenderer,
	type EmailJob,
	type QueuedContent,
} from "@tatara/email";
import { env } from "#core/config/env";
import { emailStore, suppressionStore } from "#core/email/store";
import { logger } from "#core/logging/logger";
import { sendEmail } from "#core/email/send";
import type { emails } from "#generated/emails";

/** Renders email templates; "notification" is a passthrough for pre-rendered notification emails */
async function renderWithNotifications(
	job: EmailJob,
	context: { unsubscribeUrl?: string },
): Promise<QueuedContent | null> {
	// "notification" template: variables contain pre-rendered subject/text/html
	if (job.templateKey === "notification") {
		return {
			subject: String(job.variables.subject ?? ""),
			text: String(job.variables.text ?? ""),
			html: job.variables.html ? String(job.variables.html) : undefined,
		};
	}
	// Regular email templates
	const { emails: all } = await import("#generated/emails");
	const renderer = definitionRenderer(all as never);
	return renderer(job, context);
}

export const suppressions = createSuppressionList(suppressionStore);

const unsubscribeTokens = createUnsubscribeTokens({ secret: env.EMAIL_UNSUBSCRIBE_SECRET });

export const emailQueue = createEmailQueue({
	store: emailStore,
	mailer: { send: sendEmail },
	render: renderWithNotifications,
	suppressions,
	unsubscribe: {
		tokens: unsubscribeTokens,
		async urls(job, token) {
			const base = env.APP_URL.replace(/\/$/, "");
			return {
				page: `${base}/unsubscribe/${token}`,
				oneClick: `${base}/api/email/unsubscribe/${token}`,
			};
		},
	},
	logger,
});
