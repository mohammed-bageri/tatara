---
"@tatara/observability": minor
---

Require Hono 5, `@hono/otel` 1.4 and OpenTelemetry JS 0.302. `httpTracing()` keeps tagging spans and `http.server.request.duration` with the matched route (`/orders/:id`); under Hono 5 `@hono/otel` alone would record `/*` for every request.
