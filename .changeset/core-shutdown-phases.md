---
"@tatara/core": patch
---

Shutdown hooks take `{ phase: "drain" | "close", timeoutMs }`: every drain hook runs before any close hook, and a hung hook is given up after its timeout (`hookTimeoutMs`, default 10 s) and counted failed. `handleSignals` registers its listeners once; a second `shutdown()` waits for the first. `isShuttingDown()`; `/ready` reports not ready once shutdown starts, and a readiness check that hangs past `checkTimeoutMs` (default 2 s) counts as `timeout`.
