---
"@tatara/email": patch
---

fix(email): distinguish suppression reasons for unsubscribe vs bounce/complaint

"unsubscribed" now only blocks jobs with unsubscribe links (marketing/notification emails), while bounces and complaints block all email types. Transactional emails can still be sent to users who unsubscribed from marketing.
