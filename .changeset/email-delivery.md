---
"@tatara/cli": minor
---

Apps with email and a database send through the email queue: `sendEmail`/`sendTemplate` queue (idempotency key, org, language, optional unsubscribe link) and send at once; a schedule (jobs) or the api process retries. Notification emails are queued with their key, org, language and an unsubscribe link. New tables `email_jobs`, `email_send_log`, `email_suppressions`; routes `/api/email/unsubscribe/{token}` and `/api/email/webhooks/mailgun`; env `EMAIL_UNSUBSCRIBE_SECRET`, `MAILGUN_WEBHOOK_SIGNING_KEY`. `tatara upgrade` adds them to unchanged files and lists the rest, plus the migration to generate.
