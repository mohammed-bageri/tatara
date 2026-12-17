# @tatara/temporal

## 0.1.3

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.1.2

### Patch Changes

- 63f12a9: Generated database, cache and outbox pools close in the `close` shutdown phase, after servers and workers drain. Packages that use shutdown phases peer on `@tatara/core` ^0.2.3.
- 63f12a9: The Temporal client connection closes in the shutdown's close phase, after HTTP servers and workers drained, though it is opened on first use; the worker drains in the drain phase.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.1.1

### Patch Changes

- df9495d: `mergeActivities()` with no sets is typed as an empty object, so an app with no activities compiles.

## 0.1.0

### Minor Changes

- 23f6e48: Add the `temporal` add-on and `@tatara/temporal`: durable workflows on Temporal with a lazy client (idempotent starts, `TemporalUnavailableError` answered as 503), a worker app (`apps/temporal-worker`) that follows the app's shutdown, `workflows/`, `activities/` and `workflow-schedules/` module kinds discovered by `tatara sync`, schedules synced by the `temporal:schedules` deploy command, a local Temporal dev server in compose, and `make workflow | activity | workflow-schedule` generators.
