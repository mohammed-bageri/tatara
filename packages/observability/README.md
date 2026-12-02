# @tatara/observability

Part of [tatara](https://github.com/mohammed-bageri/tatara).

`startTelemetry({ serviceName, endpoint })` starts OpenTelemetry (traces and metrics over OTLP/HTTP,
Node auto-instrumentation) and stops it on shutdown; without an endpoint it does nothing.
`httpTracing()` traces Hono requests, and `traceIds()` puts the trace and span ids on log lines.
Load it before the app (`node --import`) so instrumentation can patch the libraries it loads.

Metrics: `counter(name)`, `histogram(name)` and `gauge(name)` record through the OpenTelemetry
metrics API and go out over OTLP with the traces; they can be declared at import time, before
`startTelemetry`. Standard metrics:

- `http.server.request.duration` (s, by method, route, status) from `httpTracing()`.
- `tatara.job.enqueued` and `tatara.job.duration` (s, by topic and outcome) from `@tatara/jobs`.
- `tatara.email.sent` and `tatara.email.send.duration` from `instrumentMailer(mailer, { driver })`.
- `realtime.*` from `@tatara/realtime` with `meter: metrics.getMeter("app.realtime")`.

Logs: `logs: true` exports log records (pino's, through its auto-instrumentation) to the same
endpoint; `logs: false` exports none. Trace context crosses `enqueue` into the job's run, and an
event's subscribers run in that trace when events are dispatched through jobs.
