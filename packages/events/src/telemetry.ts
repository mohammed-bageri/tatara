/**
 * A span per subscriber delivery through `@opentelemetry/api` when the app has it (an optional
 * peer). Deliveries dispatched by a job run inside that job's span, so they join the trace the
 * event was emitted in.
 */
import { createRequire } from "node:module";
import type * as Otel from "@opentelemetry/api";

let api: typeof Otel | null | undefined;
function otel(): typeof Otel | null {
	if (api === undefined) {
		try {
			api = createRequire(import.meta.url)("@opentelemetry/api") as typeof Otel;
		} catch {
			api = null;
		}
	}
	return api;
}

export async function deliverySpan<T>(
	delivery: { event: string; eventId: string; subscriber: string; attempt: number },
	run: () => Promise<T>,
): Promise<T> {
	const o = otel();
	if (!o) return run();
	return o.trace.getTracer("@tatara/events").startActiveSpan(
		`event ${delivery.event} ${delivery.subscriber}`,
		{
			kind: o.SpanKind.CONSUMER,
			attributes: {
				"tatara.event.name": delivery.event,
				"tatara.event.id": delivery.eventId,
				"tatara.event.subscriber": delivery.subscriber,
				"tatara.event.attempt": delivery.attempt,
			},
		},
		async (span) => {
			try {
				return await run();
			} catch (error) {
				span.recordException(error as Error);
				span.setStatus({ code: o.SpanStatusCode.ERROR, message: String(error) });
				throw error;
			} finally {
				span.end();
			}
		},
	);
}
