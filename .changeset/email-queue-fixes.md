---
"@tatara/email": patch
---

fix(email): prevent duplicate sends when bookkeeping fails after successful mailer.send

Bookkeeping operations (store.update, store.log) after a successful mailer.send are now outside the retry path. Database errors during bookkeeping are logged but never re-queue an already-sent email.
