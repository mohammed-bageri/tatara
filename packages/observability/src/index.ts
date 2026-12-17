/** @tatara/observability: OpenTelemetry over OTLP, Hono request tracing, metrics, and trace ids in logs. */
import { createRequire } from "node:module";
import { httpInstrumentationMiddleware } from "@hono/otel";
import { trace } from "@opentelemetry/api";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
	BatchSpanProcessor,
	ParentBasedSampler,
	type Span,
	type SpanProcessor,
	TraceIdRatioBasedSampler,
} from "@opentelemetry/sdk-trace";
import { onShutdown } from "@tatara/core";
import type { Context, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";

export interface TelemetryOptions {
	serviceName: string;
	serviceVersion?: string;
	/** the OTLP/HTTP base URL, e.g. http://localhost:4318; without it nothing starts */
	endpoint?: string;
	/** e.g. an API key header for a hosted backend (Honeycomb, Grafana Cloud…) */
	headers?: Record<string, string>;
	/** share of new traces to keep, 0–1 (default 1); a request's parent decides for it */
	sampleRatio?: number;
	/** how often metrics go out (default 60s) */
	metricsIntervalMs?: number;
	/** auto-instrument the libraries the app uses (pg, ioredis, http, fetch…); default true */
	autoInstrument?: boolean;
	/** run on every span before it is exported, in order (e.g. to redact secrets from attributes) */
	spanProcessors?: SpanProcessor[];
	/** hides secrets that travel in paths (tokens in links) from span names and attributes */
	redactPath?: (text: string) => string;
	/**
	 * true: log records (pino's, through its auto-instrumentation, or `logs.getLogger()`'s) go to
	 * `endpoint` over OTLP too; false: none are exported. Unset, the SDK decides from the
	 * `OTEL_LOGS_EXPORTER` / `OTEL_EXPORTER_OTLP_*` environment variables, as before.
	 */
	logs?: boolean;
}

type LogRecordProcessor = NonNullable<
	NonNullable<ConstructorParameters<typeof NodeSDK>[0]>["logRecordProcessors"]
>[number];

/**
 * The OTLP log exporter and batch processor the SDK itself ships with: loaded from its own
 * dependencies, so the app installs nothing more for logs.
 */
function otlpLogs(url: string, headers: Record<string, string> | undefined): LogRecordProcessor {
	const sdk = createRequire(createRequire(import.meta.url).resolve("@opentelemetry/sdk-node"));
	const { OTLPLogExporter } = sdk("@opentelemetry/exporter-logs-otlp-http") as {
		OTLPLogExporter: new (config: { url: string; headers?: Record<string, string> }) => unknown;
	};
	const { BatchLogRecordProcessor } = sdk("@opentelemetry/sdk-logs") as {
		BatchLogRecordProcessor: new (options: { exporter: unknown }) => LogRecordProcessor;
	};
	return new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url, headers }) });
}

/** Rewrites span names and string attributes through `redact` before they are exported. */
export class RedactingSpanProcessor implements SpanProcessor {
	readonly #redact: (text: string) => string;
	constructor(redact: (text: string) => string) {
		this.#redact = redact;
	}
	onStart(): void {}
	onEnding(span: Span): void {
		for (const [key, value] of Object.entries(span.attributes)) {
			if (typeof value !== "string") continue;
			const redacted = this.#redact(value);
			if (redacted !== value) span.setAttribute(key, redacted);
		}
		const name = this.#redact(span.name);
		if (name !== span.name) span.updateName(name);
	}
	onEnd(): void {}
	forceFlush(): Promise<void> {
		return Promise.resolve();
	}
	shutdown(): Promise<void> {
		return Promise.resolve();
	}
}

/** Starts OpenTelemetry for this process and flushes it on shutdown; null when no endpoint is set. */
export function startTelemetry(options: TelemetryOptions): NodeSDK | null {
	if (!options.endpoint) return null;
	// the base URL; an endpoint given with its /v1/traces path works too
	const base = options.endpoint.replace(/\/+$/, "").replace(/\/v1\/traces$/, "");
	const sdk = new NodeSDK({
		resource: resourceFromAttributes({
			"service.name": options.serviceName,
			...(options.serviceVersion ? { "service.version": options.serviceVersion } : {}),
		}),
		spanProcessors: [
			...(options.redactPath ? [new RedactingSpanProcessor(options.redactPath)] : []),
			...(options.spanProcessors ?? []),
			new BatchSpanProcessor({
				exporter: new OTLPTraceExporter({ url: `${base}/v1/traces`, headers: options.headers }),
			}),
		],
		...(options.logs === undefined
			? {}
			: {
					logRecordProcessors: options.logs ? [otlpLogs(`${base}/v1/logs`, options.headers)] : [],
				}),
		metricReaders: [
			new PeriodicExportingMetricReader({
				exporter: new OTLPMetricExporter({ url: `${base}/v1/metrics`, headers: options.headers }),
				exportIntervalMillis: options.metricsIntervalMs ?? 60_000,
			}),
		],
		// a caller's "sampled" flag can't push sampling past the ratio (it would bill you for its traffic)
		sampler: new ParentBasedSampler({
			root: new TraceIdRatioBasedSampler(options.sampleRatio ?? 1),
			remoteParentSampled: new TraceIdRatioBasedSampler(options.sampleRatio ?? 1),
		}),
		instrumentations:
			options.autoInstrument === false
				? []
				: [
						getNodeAutoInstrumentations({
							// noisy, and file reads are rarely what's slow
							"@opentelemetry/instrumentation-fs": { enabled: false },
							// httpTracing makes the server span, with the route. Not patching the server at all:
							// an *ignored* request would suppress tracing for everything inside it
							"@opentelemetry/instrumentation-http": {
								disableIncomingRequestInstrumentation: true,
							},
						}),
					],
	});
	sdk.start();
	onShutdown("telemetry", () => sdk.shutdown());
	return sdk;
}

/**
 * Traces each Hono request (route, status, duration) as a span, joining an incoming trace, and
 * records `http.server.request.duration` (by method, route and status).
 */
export function httpTracing(serviceName: string): MiddlewareHandler {
	// Hono 5's routePath(c) is this middleware's own "/*" once next() returns; -1 is the matched route
	const route = (c: Context) => routePath(c, -1);
	// typed with the app's own Hono, not the one @hono/otel was built against
	return httpInstrumentationMiddleware({
		serviceName,
		getRoute: route,
		spanNameFactory: (c) => `${c.req.method} ${route(c)}`,
	}) as unknown as MiddlewareHandler;
}

/** For pino's `mixin`: the active trace and span ids, so a log line links to its trace. */
export function traceIds(): Record<string, string> {
	const span = trace.getActiveSpan()?.spanContext();
	return span ? { trace_id: span.traceId, span_id: span.spanId } : {};
}

export {
	type Counter,
	counter,
	gauge,
	histogram,
	instrumentMailer,
	type MetricOptions,
	type Recorder,
} from "./metrics.ts";
