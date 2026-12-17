# @tatara/delete-guards

## 0.1.1

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/http@0.10.0

## 0.1.0

### Minor Changes

- 63f12a9: Add `@tatara/delete-guards`: `defineDeleteGuard(resource, (id, ctx) => reason | null, { name })` lets a module veto deleting another module's records; `assertDeletable(resource, ids, ctx)` runs every guard for the resource (in the caller's transaction) and throws `DeleteBlockedError`, a 409 `DELETE_BLOCKED` whose `details.refusals` lists each guard's code and message.

### Patch Changes

- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/http@0.9.0
