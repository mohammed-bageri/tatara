import { randomUUID } from "node:crypto";
import {
	buildConsumerMap,
	type ConsumerDefinition,
	type JobEnvelope,
	parsePayload,
	UnknownTopicError,
} from "./define.ts";
import type { JobDriver } from "./driver.ts";

export interface EnqueueOptions {
	/** the org the job acts for (default: none, platform work) */
	orgId?: string | null;
	/** the request enqueuing it: the job's logs and context carry it */
	requestId?: string | null;
	/** wait this long before the first run */
	delayMs?: number;
	/** the caller's transaction: with the Postgres driver the job commits (or not) with it */
	executor?: unknown;
}

const DEFAULT_ATTEMPTS = 3;

/**
 * The app's job producer. `Topics` (topic → payload, `TopicsOf<typeof consumers>`) types it; pass
 * `consumers` too and a payload they would reject throws here instead of in the worker.
 */
export function createJobs<Topics extends object = Record<string, unknown>>(options: {
	driver: JobDriver;
	// biome-ignore lint/suspicious/noExplicitAny: any consumer, whatever its payload type
	consumers?: readonly ConsumerDefinition<string, any>[];
}) {
	const byTopic = options.consumers ? buildConsumerMap(options.consumers) : undefined;

	async function enqueueMany<T extends keyof Topics & string>(
		topic: T,
		payloads: readonly Topics[T][],
		opts: EnqueueOptions = {},
	): Promise<string[]> {
		const consumer = byTopic?.get(topic);
		if (byTopic && !consumer) throw new UnknownTopicError(`No consumer for topic "${topic}"`);
		if (consumer) for (const data of payloads) parsePayload(consumer, data);
		if (payloads.length === 0) return [];
		const enqueuedAt = new Date().toISOString();
		const jobs = payloads.map((data) => ({
			job: {
				id: randomUUID(),
				topic,
				data,
				orgId: opts.orgId ?? null,
				...(opts.requestId ? { requestId: opts.requestId } : {}),
				attempt: 1,
				maxAttempts: consumer?.attempts ?? DEFAULT_ATTEMPTS,
				enqueuedAt,
			} satisfies JobEnvelope,
			delayMs: opts.delayMs ?? 0,
		}));
		await options.driver.send(jobs, opts.executor);
		return jobs.map(({ job }) => job.id);
	}

	return {
		driver: options.driver,
		/** Stores a job for the consumer with this topic. Consumers validate it again when it runs. */
		async enqueue<T extends keyof Topics & string>(
			topic: T,
			data: Topics[T],
			opts: EnqueueOptions = {},
		): Promise<string> {
			const [id] = await enqueueMany(topic, [data], opts);
			return id as string;
		},
		/** Stores one job per payload, in one write; ids in order. */
		enqueueMany,
	};
}
