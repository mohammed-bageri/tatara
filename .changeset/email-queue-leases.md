---
"@tatara/email": minor
---

Breaking for custom stores: `EmailQueueStore.update(id, patch, lease?)` now returns whether it updated, and with `lease` updates only a "processing" job whose `claimedUntil` equals it. The queue renews a batch's leases once half spent and makes every status change conditional on its lease, so a reclaimed job isn't sent or overwritten by the old worker. After a successful send, a failing status update or send-log write is logged instead of retrying the email.
