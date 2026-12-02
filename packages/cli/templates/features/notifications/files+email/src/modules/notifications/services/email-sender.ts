import type { EmailContent, SendOptions } from "@tatara/notifications";
import { emailQueue } from "#core/email/queue";

/**
 * Notification email sender that routes through the email queue for suppression, logging, and unsubscribe.
 * Receives orgId and language through SendOptions (populated by the notifier).
 */
export const notificationEmailSender = {
	async send(
		message: { to: string } & EmailContent,
		options?: SendOptions,
	): Promise<void> {
		await emailQueue.enqueue({
			orgId: options?.orgId ?? "global",
			templateKey: "notification",
			recipient: message.to,
			variables: {
				subject: message.subject,
				text: message.text,
				html: message.html,
			},
			idempotencyKey: options?.idempotencyKey ?? `notification:${message.to}:${Date.now()}`,
			language: options?.language,
			unsubscribeLink: true, // notifications should have unsubscribe links
		});
	},
};
