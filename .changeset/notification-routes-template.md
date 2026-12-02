---
"@tatara/cli": minor
---

Notifications: generated apps get notification preferences (categories, quiet hours, digests; tables `notification_preferences` and `deferred_notifications`, `schedules/release.ts`, `consumers/digest.ts`), and the inbox routes file is now a few lines mounting `notificationRoutes` from `@tatara/notifications/routes`. `tatara upgrade` replaces an unchanged routes file with that wiring and says what to change in a customised one.
