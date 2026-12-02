import { backoff, type CoreLogger } from "@tatara/core";
import {
	buildConsumerMap,
	type ConsumerDefinition,
	type InvalidPayloadError,
	type JobEnvelope,
	parsePayload,
	UnknownTopicError,
} from "./define.ts";

export type Outcome =
	| { status: "done" }
	| { status: "retry"; delayMs: number; error: unknown }
	| { status: "dead"; error: unknown };

const MAX_BACKOFF_MS = 60 * 60 * 1000;

/**
 * Doubles from `baseMs` per attempt, capped at an hour.
 * @deprecated use `backoff` from `@tatara/core`; consumers' retries now add jitter.
 */
export function backoffDelay(baseMs: number, attempt: number): number {
	return backoff({ baseMs, maxMs: MAX_BACKOFF_MS, jitter: 0 }, attempt);
}

/**
 * Where a driver takes a job from, and what it hands back to the store. `lost`: the broker gave up
 * on the job without running it (it kept stalling), so it goes straight to the dead-letter path.
 */
export type JobHandler = (job: JobEnvelope, options?: { lost?: unknown }) => Promise<Outcome>;

/**
 * Runs one delivery of a job and says what the driver should do next. Every driver uses this, so
 * validation, retries and the dead-letter hook behave the same on Redis, Postgres and Kafka.
 */
export function jobHandler(
	consumers: readonly ConsumerDefinition[],
	logger: CoreLogger,
): JobHandler {
	const byTopic = buildConsumerMap(consumers);
	return async (job, options) => {
		const requestId = job.requestId ?? null;
		const log = logger.child({
			jobId: job.id,
			topic: job.topic,
			attempt: job.attempt,
			...(requestId ? { requestId } : {}),
		});
		const ctx = { logger: log, jobId: job.id, attempt: job.attempt, orgId: job.orgId, requestId };
		const consumer = byTopic.get(job.topic);
		const dead = async (error: unknown): Promise<Outcome> => {
			log.error({ err: error }, "job dead");
			try {
				await consumer?.onDeadLetter?.(job.data, { ...ctx, error });
			} catch (hookError) {
				log.error({ err: hookError }, "onDeadLetter failed");
			}
			return { status: "dead", error };
		};
		if (options?.lost !== undefined) return dead(options.lost);
		if (!consumer) return dead(new UnknownTopicError(`No consumer for topic "${job.topic}"`));
		// redelivered past its attempts: the worker died during each one, so stop trying
		if (job.attempt > (consumer.attempts ?? job.maxAttempts))
			return dead(new Error(`Job ${job.id} was lost by its worker on every attempt`));
		let data: unknown;
		try {
			data = parsePayload(consumer, job.data);
		} catch (error) {
			// a payload that doesn't validate never will: no retries
			return dead(error as InvalidPayloadError);
		}
		try {
			await consumer.handle(data as never, ctx);
			return { status: "done" };
		} catch (error) {
			// the consumer's own setting wins: a producer may not have known it
			if (job.attempt >= (consumer.attempts ?? job.maxAttempts)) return dead(error);
			const delayMs = backoff(
				{ baseMs: consumer.backoffMs ?? 1000, maxMs: MAX_BACKOFF_MS },
				job.attempt,
			);
			log.warn({ err: error, delayMs }, "job failed, retrying");
			return { status: "retry", delayMs, error };
		}
	};
}
