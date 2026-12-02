/**
 * Trace context across enqueue → consumer, and job metrics, through `@opentelemetry/api` when the
 * app has it (an optional peer). Without it, or before an SDK starts, all of this is a no-op.
 */
import { createRequire } from "node:module";
import type * as Otel from "@opentelemetry/api";
import type { JobEnvelope } from "./define.ts";

let api: typeof Otel | null | undefined;
function otel(): typeof Otel | null {
	if (api === undefined) {
		try {
			// one global registry per API major: this copy sees the SDK the app started
			api = createRequire(import.meta.url)("@opentelemetry/api") as typeof Otel;
		} catch {
			api = null;
		}
	}
	return api;
}

/** The active trace context as W3C headers (traceparent, tracestate), to travel on a job. */
export function traceCarrier(): Record<string, string> | undefined {
	const o = otel();
	if (!o) return undefined;
	const carrier: Record<string, string> = {};
	o.propagation.inject(o.context.active(), carrier);
	return Object.keys(carrier).length > 0 ? carrier : undefined;
}

// instruments of the meter provider they were made with: one registered later replaces them
let instruments:
	| { provider: Otel.MeterProvider; duration: Otel.Histogram; enqueued: Otel.Counter }
	| undefined;
function meters(o: typeof Otel) {
	const provider = o.metrics.getMeterProvider();
	if (instruments?.provider !== provider) {
		const meter = provider.getMeter("@tatara/jobs");
		instruments = {
			provider,
			duration: meter.createHistogram("tatara.job.duration", {
				description: "One delivery of a job, by topic and outcome (done, retry, dead, cancelled).",
				unit: "s",
			}),
			enqueued: meter.createCounter("tatara.job.enqueued", {
				description: "Jobs stored, by topic.",
			}),
		};
	}
	return instruments;
}

export function countEnqueued(topic: string, count: number): void {
	const o = otel();
	if (o) meters(o).enqueued.add(count, { "tatara.job.topic": topic });
}

/**
 * Runs one delivery in a consumer span whose parent is the context the job was enqueued in, and
 * records `tatara.job.duration`.
 */
export async function traced<T extends { status: string; error?: unknown }>(
	job: JobEnvelope,
	run: () => Promise<T>,
): Promise<T> {
	const o = otel();
	if (!o) return run();
	const parent = job.meta ? o.propagation.extract(o.ROOT_CONTEXT, job.meta) : o.ROOT_CONTEXT;
	const started = performance.now();
	const attributes = {
		"messaging.operation.type": "process",
		"messaging.message.id": job.id,
		"tatara.job.topic": job.topic,
		"tatara.job.attempt": job.attempt,
	};
	return o.trace
		.getTracer("@tatara/jobs")
		.startActiveSpan(
			`job ${job.topic}`,
			{ kind: o.SpanKind.CONSUMER, attributes },
			parent,
			async (span) => {
				let outcome = "error";
				try {
					const result = await run();
					outcome = result.status;
					if (result.error !== undefined) {
						span.recordException(result.error as Error);
						span.setStatus({ code: o.SpanStatusCode.ERROR, message: String(result.error) });
					}
					return result;
				} catch (error) {
					span.recordException(error as Error);
					span.setStatus({ code: o.SpanStatusCode.ERROR, message: String(error) });
					throw error;
				} finally {
					span.setAttribute("tatara.job.outcome", outcome);
					span.end();
					meters(o).duration.record((performance.now() - started) / 1000, {
						"tatara.job.topic": job.topic,
						"tatara.job.outcome": outcome,
					});
				}
			},
		);
}
