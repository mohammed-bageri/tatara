import { type EmailDefinition, renderEmail } from "@tatara/email";
import { mailer } from "#core/email/mailer";
import type { emails } from "#generated/emails";

export type { EmailMessage } from "@tatara/email";

/** Sends straight through the mailer (an app without a database has no queue). */
export const { send: sendEmail } = mailer;

type Templates = { [E in (typeof emails)[number] as E["name"]]: Parameters<E["render"]>[0] };

/** Renders an `emails/*.ts` template in `language` and sends it. */
export async function sendTemplate<N extends keyof Templates & string>(
	name: N,
	to: string,
	data: Templates[N],
	language = "en",
): Promise<void> {
	// loaded on first use: core doesn't import module code until it's needed
	const { emails: all } = await import("#generated/emails");
	// read as any template: an app without templates has an empty list
	const template = (all as readonly EmailDefinition[]).find((e) => e.name === name);
	if (!template) throw new Error(`No email template named "${name}"`);
	await sendEmail({ to, ...renderEmail(template, data, language) });
}
