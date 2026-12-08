---
"@tatara/delete-guards": minor
---

Add `@tatara/delete-guards`: `defineDeleteGuard(resource, (id, ctx) => reason | null, { name })` lets a module veto deleting another module's records; `assertDeletable(resource, ids, ctx)` runs every guard for the resource (in the caller's transaction) and throws `DeleteBlockedError`, a 409 `DELETE_BLOCKED` whose `details.refusals` lists each guard's code and message.
