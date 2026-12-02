---
"@tatara/email": patch
---

fix(email): renew lease per job to prevent expiration on slow batches

The queue now renews the lease before processing each job in a batch, preventing another worker from reclaiming and double-sending emails when batches take longer than the lease duration.
