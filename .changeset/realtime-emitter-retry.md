---
"@tatara/realtime": patch
---

A Redis emitter that failed to load or connect is tried again on the next publish instead of failing every publish for the life of the process. A publish-only process closes its Redis connection in the shutdown's close phase, after the work that publishes drained. Channel patterns are compiled once, not on every subscribe.
