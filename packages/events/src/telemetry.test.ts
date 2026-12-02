import { context, metrics, propagation, trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { createJobs, inlineDriver } from "@tatara/jobs";
import { pino } from "pino";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createEvents, defineEvent, defineSubscriber, memoryEventStore } from "./index.ts";

const logger = pino({ level: "silent" });
const noteCreated = defineEvent({
	name: "notes.note.created",
	schema: z.object({ noteId: z.string() }),
});

const exporter = new InMemorySpanExporter();
const sdk = new NodeSDK({
	spanProcessors: [new SimpleSpanProcessor({ exporter })],
	logRecordProcessors: [],
	instrumentations: [],
});
afterEach(async () => {
	await sdk.shutdown();
	for (const api of [trace, context, propagation, metrics]) api.disable();
});

it("runs a subscriber in the trace the event was emitted in, through the jobs relay", async () => {
	sdk.start();
	const traces: (string | undefined)[] = [];
	const subscriber = defineSubscriber({
		name: "notes.index",
		event: noteCreated.name,
		async handle() {
			traces.push(trace.getActiveSpan()?.spanContext().traceId);
		},
	});
	const store = memoryEventStore();
	const driver = inlineDriver({ consumers: async () => [events.consumer], logger });
	const events = createEvents({
		store,
		transaction: (fn) => store.transaction(fn),
		events: [noteCreated],
		subscribers: [subscriber],
		jobs: createJobs({ driver }),
		logger,
	});
	const request = await trace.getTracer("test").startActiveSpan("request", async (span) => {
		await events.transaction((tx) =>
			events.emit(tx, noteCreated, { payload: { noteId: "n1" }, orgId: "o1" }),
		);
		span.end();
		return span.spanContext();
	});
	for (let i = 0; i < 100 && traces.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
	await driver.drain();
	expect(traces).toEqual([request.traceId]);
	const delivery = exporter
		.getFinishedSpans()
		.find((span) => span.name === "event notes.note.created notes.index");
	expect(delivery?.spanContext().traceId).toBe(request.traceId);
	expect(delivery?.attributes["tatara.event.subscriber"]).toBe("notes.index");
});
