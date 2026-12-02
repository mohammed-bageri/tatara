import { randomUUID } from "node:crypto";
import { type EmailDefinition, type EmailMessage, messageVariables, renderEmail } from "@tatara/email";
import { mailer } from "#core/email/mailer";
import { emailQueue } from "#core/email/queue";
import { logger } from "#core/logging/logger";
import type { emails } from "#generated/emails";

export type { EmailMessage } from "@tatara/email";

export interface SendEmailOptions {
	/** suppressions are kept per organization; default "" (the app's own mail) */
	orgId?: string;
	/** the same key sends once, however often this runs; default a new key per call */
	idempotencyKey?: string;
	language?: string;
	/**
	 * Adds a signed unsubscribe link and List-Unsubscribe headers, for mail people may opt out of.
	 * An unsubscribe stops only such mail; bounces and complaints stop every email to the address.
	 */
	unsubscribeLink?: boolean;
	/** your transaction: the email is queued only if it commits, and goes out on the next queue run */
	executor?: unknown;
}

/** Sends what is due now, so a sign-in code doesn't wait for the next queue run. */
async function deliverNow(options: SendEmailOptions): Promise<void> {
	if (options.executor !== undefined) return;
	// already queued: a failure here leaves it to the next run
	await emailQueue.process({ limit: 10 }).catch((err) => logger.warn({ err }, "email queued; sending it now failed"));
}

async function queue(
	templateKey: string,
	recipient: string,
	variables: Record<string, unknown>,
	options: SendEmailOptions & { replyTo?: string },
): Promise<void> {
	await emailQueue.enqueue({
		orgId: options.orgId ?? "",
		templateKey,
		recipient,
		variables,
		idempotencyKey: options.idempotencyKey ?? randomUUID(),
		...(options.language ? { language: options.language } : {}),
		...(options.replyTo ? { replyTo: options.replyTo } : {}),
		...(options.unsubscribeLink ? { unsubscribeLink: true } : {}),
		...(options.executor !== undefined ? { executor: options.executor } : {}),
	});
	await deliverNow(options);
}

/**
 * Queues the email and sends it now (#core/email/queue). A message the queue can't carry (several
 * recipients, cc, bcc, attachments or Mailgun variables) goes straight to the mailer instead.
 */
export async function sendEmail(message: EmailMessage, options: SendEmailOptions = {}): Promise<void> {
	const { to, cc, bcc, attachments, variables, replyTo, ...content } = message;
	const recipients = [to].flat();
	if (recipients.length !== 1 || cc || bcc || attachments?.length || variables) {
		await mailer.send(message);
		return;
	}
	await queue("message", recipients[0] as string, messageVariables(content), {
		...options,
		...(replyTo ? { replyTo } : {}),
	});
}

/** A notification's email: queued with its idempotency key, org and language, with an unsubscribe link. */
export async function sendNotificationEmail(
	message: { to: string; subject: string; text: string; html?: string },
	options?: { idempotencyKey: string; orgId: string; language: string },
): Promise<void> {
	const { to, ...content } = message;
	await queue("notification", to, messageVariables(content), { ...options, unsubscribeLink: true });
}

type Templates = { [E in (typeof emails)[number] as E["name"]]: Parameters<E["render"]>[0] };

/** Queues an `emails/*.ts` template in `language` (rendered when it's sent) and sends it now. */
export async function sendTemplate<N extends keyof Templates & string>(
	name: N,
	to: string,
	data: Templates[N],
	language = "en",
	options: SendEmailOptions = {},
): Promise<void> {
	// loaded on first use: core doesn't import module code until it's needed
	const { emails: all } = await import("#generated/emails");
	// read as any template: an app without templates has an empty list
	const template = (all as readonly EmailDefinition[]).find((e) => e.name === name);
	if (!template) throw new Error(`No email template named "${name}"`);
	// fails here on bad data rather than at every retry
	renderEmail(template, data, language);
	await queue(name, to, data as Record<string, unknown>, { ...options, language });
}
