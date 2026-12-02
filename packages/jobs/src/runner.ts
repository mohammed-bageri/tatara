import { backoff, type CoreLogger } from "@tatara/core";
import {
	buildConsumerMap,
	type ConsumerDefinition,
	type InvalidPayloadError,
	type JobEnvelope,
	JobTimeoutError,
	parsePayload,
	UnknownTopicError,
} from "./define.ts";
import { traced } from "./telemetry.ts";

export type Outcome =
	| { status: "done" }
	| { status: "retry"; delayMs: number; error: unknown }
	| { status: "dead"; error: unknown }
	/** the driver's signal aborted (cancelled, or its claim went to another worker): record nothing */
	| { status: "cancelled" };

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
 * `signal`: the driver aborts it when the job is cancelled mid-run.
 */
export type JobHandler = (
	job: JobEnvelope,
	options?: { lost?: unknown; signal?: AbortSignal },
) => Promise<Outcome>;

/** Runs `fn` until it settles, `timeoutMs` passes or `outer` aborts, whichever is first. */
async function runAttempt(
	fn: (signal: AbortSignal) => Promise<void>,
	timeoutMs: number | undefined,
	outer: AbortSignal | undefined,
): Promise<void> {
	const controller = new AbortController();
	const forward = () => controller.abort(outer?.reason);
	if (outer?.aborted) forward();
	outer?.addEventListener("abort", forward, { once: true });
	const timer =
		timeoutMs !== undefined
			? setTimeout(
					() => controller.abort(new JobTimeoutError(`Job timed out after ${timeoutMs}ms`)),
					timeoutMs,
				)
			: undefined;
	const stopped = new Promise<never>((_, reject) => {
		if (controller.signal.aborted) reject(controller.signal.reason);
		controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
			once: true,
		});
	});
	// whichever loses the race settles unobserved
	stopped.catch(() => {});
	const work = controller.signal.aborted ? stopped : fn(controller.signal);
	work.catch(() => {});
	try {
		await Promise.race([work, stopped]);
	} finally {
		clearTimeout(timer);
		outer?.removeEventListener("abort", forward);
	}
}

/**
 * Runs one delivery of a job and says what the driver should do next. Every driver uses this, so
 * validation, retries and the dead-letter hook behave the same on Redis, Postgres and Kafka.
 */
export function jobHandler(
	consumers: readonly ConsumerDefinition[],
	logger: CoreLogger,
): JobHandler {
	const byTopic = buildConsumerMap(consumers);
	const handle: JobHandler = async (job, options) => {
		const requestId = job.requestId ?? null;
		const log = logger.child({
			jobId: job.id,
			topic: job.topic,
			attempt: job.attempt,
			...(requestId ? { requestId } : {}),
		});
		const ctx = { logger: log, jobId: job.id, attempt: job.attempt, orgId: job.orgId, requestId };
		const consumer = byTopic.get(job.topic);
		const signal = options?.signal;
		const dead = async (error: unknown): Promise<Outcome> => {
			log.error({ err: error }, "job dead");
			try {
				await consumer?.onDeadLetter?.(job.data, {
					...ctx,
					signal: new AbortController().signal,
					error,
				});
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
		if (signal?.aborted) return { status: "cancelled" };
		try {
			await runAttempt(
				(attemptSignal) => consumer.handle(data as never, { ...ctx, signal: attemptSignal }),
				consumer.timeoutMs,
				signal,
			);
			return { status: "done" };
		} catch (error) {
			if (signal?.aborted) {
				log.info({ reason: String(signal.reason) }, "job cancelled");
				return { status: "cancelled" };
			}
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
	return (job, options) => traced(job, () => handle(job, options));
}
