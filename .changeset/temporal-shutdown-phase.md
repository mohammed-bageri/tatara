---
"@tatara/temporal": patch
---

The Temporal client connection closes in the shutdown's close phase, after HTTP servers and workers drained, though it is opened on first use; the worker drains in the drain phase.
