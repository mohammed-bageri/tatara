---
"@tatara/notifications": minor
---

Notification categories (`defineNotificationCategory`, with default channels, urgency, `required` and digest mode) and per-user, per-org preferences (`createNotificationPreferences`): channel switches per category, quiet hours with a timezone, and hourly or daily email digests. `createNotifier({ preferences })` asks them after `allow`; urgent notifications and in-app go at once, held channels wait in the preference store until `release()` sends them, and the new `notifications.digest` consumer sends each digest as one email. Memory, Drizzle (pg/mysql) and Prisma preference stores. New `@tatara/notifications/routes`: `notificationRoutes()` serves the inbox, push tokens and `GET|PATCH /preferences`.
