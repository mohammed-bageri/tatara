import {
	appendUnsubscribeLink,
	createEmailQueue,
	createSuppressionList,
	createUnsubscribeTokens,
	definitionRenderer,
	type EmailDefinition,
	renderMessage,
} from "@tatara/email";
import { env } from "#core/config/env";
import { mailer } from "#core/email/mailer";
import { emailStore, suppressionStore } from "#core/email/store";
import { logger } from "#core/logging/logger";

/** Bounced, complained and unsubscribed addresses, per organization. */
export const suppressions = createSuppressionList(suppressionStore);

export const unsubscribeTokens = createUnsubscribeTokens({ secret: env.EMAIL_UNSUBSCRIBE_SECRET });

/**
 * Every email the app sends: once per idempotency key, retried with backoff, logged, and checked
 * against the suppression list. `sendEmail` and `sendTemplate` in #core/email/send queue here.
 */
export const emailQueue = createEmailQueue({
	store: emailStore,
	mailer,
	suppressions,
	async render(job, context) {
		const message = renderMessage(job, context);
		if (message) return message;
		// loaded on first use: core doesn't import module code until it's needed
		const { emails } = await import("#generated/emails");
		return definitionRenderer(emails as readonly EmailDefinition[], {
			layout: (html, _job, url) => (url ? appendUnsubscribeLink(html, url, job.language) : html),
		})(job, context);
	},
	unsubscribe: {
		tokens: unsubscribeTokens,
		// the page (GET) and the one-click address mail clients POST to (RFC 8058)
		async urls(_job, token) {
			const url = `${env.APP_URL.replace(/\/$/, "")}/api/email/unsubscribe/${token}`;
			return { page: url, oneClick: url };
		},
	},
	logger,
});
