/** App metrics over the OpenTelemetry metrics API, exported with the traces by `startTelemetry`. */
import { type Attributes, type Meter, type MeterProvider, metrics } from "@opentelemetry/api";

export interface MetricOptions {
	description?: string;
	/** UCUM, e.g. "s", "ms", "By", "{job}" */
	unit?: string;
	/** the meter (instrumentation scope) it belongs to; default "app" */
	meter?: string;
}

/**
 * Made against the meter provider registered when first used, and again when another is registered:
 * an instrument declared at import time, before `startTelemetry`, still records.
 */
function lazy<I>(meterName: string, make: (meter: Meter) => I): () => I {
	let cached: { provider: MeterProvider; instrument: I } | undefined;
	return () => {
		const provider = metrics.getMeterProvider();
		if (cached?.provider !== provider)
			cached = { provider, instrument: make(provider.getMeter(meterName)) };
		return cached.instrument;
	};
}

export interface Counter {
	add(value?: number, attributes?: Attributes): void;
}
export interface Recorder {
	record(value: number, attributes?: Attributes): void;
}

/** A monotonic count, e.g. `counter("orders.placed").add(1, { plan })`. */
export function counter(name: string, options: MetricOptions = {}): Counter {
	const { meter = "app", ...rest } = options;
	const get = lazy(meter, (m) => m.createCounter(name, rest));
	return { add: (value = 1, attributes) => get().add(value, attributes) };
}

/** A distribution, e.g. a duration in seconds. */
export function histogram(name: string, options: MetricOptions = {}): Recorder {
	const { meter = "app", ...rest } = options;
	const get = lazy(meter, (m) => m.createHistogram(name, rest));
	return { record: (value, attributes) => get().record(value, attributes) };
}

/** The current value of something, e.g. a queue's depth. */
export function gauge(name: string, options: MetricOptions = {}): Recorder {
	const { meter = "app", ...rest } = options;
	const get = lazy(meter, (m) => m.createGauge(name, rest));
	return { record: (value, attributes) => get().record(value, attributes) };
}

const emailSent = counter("tatara.email.sent", {
	meter: "@tatara/observability",
	description: "Emails handed to the provider, by driver and outcome (sent, failed).",
});
const emailDuration = histogram("tatara.email.send.duration", {
	meter: "@tatara/observability",
	description: "How long the provider took to accept an email.",
	unit: "s",
});

/**
 * The same mailer, recording `tatara.email.sent` and `tatara.email.send.duration` for every send,
 * e.g. `instrumentMailer(createMailer(...), { driver: env.MAIL_DRIVER })`.
 */
export function instrumentMailer<M extends { send(message: never): Promise<unknown> }>(
	mailer: M,
	attributes: { driver?: string } = {},
): M {
	const base = attributes.driver ? { "tatara.email.driver": attributes.driver } : {};
	const send = async (message: never) => {
		const started = performance.now();
		let outcome = "failed";
		try {
			const sent = await mailer.send(message);
			outcome = "sent";
			return sent;
		} finally {
			const at = { ...base, "tatara.email.outcome": outcome };
			emailSent.add(1, at);
			emailDuration.record((performance.now() - started) / 1000, at);
		}
	};
	return Object.assign(Object.create(mailer) as M, { send });
}
