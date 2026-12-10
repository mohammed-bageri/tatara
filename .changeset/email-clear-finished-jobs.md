---
"@tatara/email": patch
"@tatara/cli": patch
---

The email queue now empties a job's `variables` once it is sent, failed for good or cancelled; the send log keeps their hash. Before, every queued email kept its content in `email_jobs` for good, including sign-in codes, reset links and invitation links sent through `sendEmail`. `EmailJobPatch` gains `variables`: an app with its own `EmailQueueStore` must write it in `update` and `updateWhere` (the Drizzle, Prisma and memory stores do). Jobs finished before this release keep their content; clear them with `UPDATE email_jobs SET variables = '{}' WHERE status IN ('sent', 'failed', 'cancelled')`.
