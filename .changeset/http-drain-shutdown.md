---
"@tatara/http": patch
---

`startServer` drains in the shutdown's drain phase, before connections the app opened lazily close; idle keep-alive connections close at once and connections still busy after `drainTimeoutMs` (default 10 s) are dropped, so a hung request can't hold shutdown open.
