---
"@tatara/email": minor
---

Drizzle (`@tatara/email/drizzle`) and Prisma (`@tatara/email/prisma`) queue and suppression stores, with lease-conditional updates. A bounce or complaint now replaces an existing "unsubscribed" suppression (custom `SuppressionStore.add` must do the same). New: `messageVariables`/`renderMessage` for pre-rendered mail, `runEmailQueue`, `memoryReplayGuard`, `appendUnsubscribeLink`; rendered content may carry headers, tags and priority.
