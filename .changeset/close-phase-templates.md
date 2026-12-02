---
"@tatara/cli": patch
"@tatara/http": patch
"@tatara/jobs": patch
"@tatara/temporal": patch
"@tatara/realtime": patch
---

Generated database, cache and outbox pools close in the `close` shutdown phase, after servers and workers drain. Packages that use shutdown phases peer on `@tatara/core` ^0.2.3.
