---
"@tatara/events": minor
---

With `@opentelemetry/api` installed (an optional peer), each subscriber delivery runs in an `event <name> <subscriber>` span. Dispatched through `@tatara/jobs`, it joins the trace the event was emitted in.
