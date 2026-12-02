import { createMailer } from "@tatara/email";
import { env } from "#core/config/env";
import { logger } from "#core/logging/logger";

/** SMTP (Mailpit locally) or Mailgun, or only a log line when EMAIL_DRIVER=console. */
export const mailer = createMailer({
	driver: env.EMAIL_DRIVER,
	smtpUrl: env.SMTP_URL,
	...(env.MAILGUN_API_KEY && env.MAILGUN_DOMAIN
		? { mailgun: { apiKey: env.MAILGUN_API_KEY, domain: env.MAILGUN_DOMAIN, apiUrl: env.MAILGUN_API_URL } }
		: {}),
	from: env.EMAIL_FROM,
	logger,
});
