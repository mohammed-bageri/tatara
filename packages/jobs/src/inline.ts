import type { CoreLogger } from "@tatara/core";
import { type ConsumerDefinition, JobCancelledError, type JobEnvelope } from "./define.ts";
import type { JobDriver } from "./driver.ts";
import { type JobHandler, jobHandler, type Outcome } from "./runner.ts";

export interface InlineDriver extends JobDriver {
	/** resolves once every job sent so far, and every retry, has finished */
	drain(): Promise<void>;
	/** jobs that ended dead, newest last */
	readonly dead: JobEnvelope[];
}

interface Entry {
	job: JobEnvelope;
	/** set while it waits */
	timer?: ReturnType<typeof setTimeout>;
	/** set while it runs */
	controller?: AbortController;
	finish(): void;
}

/**
 * Runs jobs in this process, right after they're sent: for tests and for development without a
 * worker. Nothing survives a restart. `retryDelay` lets tests skip the backoff.
 */
export function inlineDriver(options: {
	/** or a function that loads them on first send, so the producer needn't import them */
	consumers: readonly ConsumerDefinition[] | (() => Promise<readonly ConsumerDefinition[]>);
	logger: CoreLogger;
	retryDelay?: (delayMs: number) => number;
}): InlineDriver {
	let handler: Promise<JobHandler> | undefined;
	const handle = async (job: JobEnvelope, signal: AbortSignal) => {
		const { consumers } = options;
		handler ??= (async () =>
			jobHandler(
				typeof consumers === "function" ? await consumers() : consumers,
				options.logger,
			))().catch((error: unknown) => {
			// the next send loads them again instead of failing forever
			handler = undefined;
			throw error;
		});
		return (await handler)(job, { signal });
	};
	const pending = new Set<Promise<void>>();
	const dead: JobEnvelope[] = [];
	// by job id: the attempt that waits or runs
	const entries = new Map<string, Entry>();
	// by topic and key: the job holding it, and until when once it succeeded
	const keys = new Map<string, { id: string; ttlMs: number; until?: number }>();
	const keyOf = (topic: string, key: string) => `${topic}\u0000${key}`;

	const settleKey = (job: JobEnvelope, status: Outcome["status"] | "error") => {
		if (!job.key || status === "retry") return;
		const k = keyOf(job.topic, job.key);
		const held = keys.get(k);
		if (held?.id !== job.id) return;
		if (status === "done" && held.ttlMs > 0) held.until = Date.now() + held.ttlMs;
		else keys.delete(k);
	};

	const schedule = (job: JobEnvelope, delayMs: number) => {
		const run = new Promise<void>((resolve) => {
			const entry: Entry = { job, finish: resolve };
			entries.set(job.id, entry);
			entry.timer = setTimeout(async () => {
				entry.timer = undefined;
				const controller = new AbortController();
				entry.controller = controller;
				let status: Outcome["status"] | "error" = "error";
				try {
					const outcome = await handle(job, controller.signal);
					status = outcome.status;
					if (outcome.status === "retry")
						schedule(
							{ ...job, attempt: job.attempt + 1 },
							options.retryDelay ? options.retryDelay(outcome.delayMs) : outcome.delayMs,
						);
					if (outcome.status === "dead") dead.push(job);
				} catch (err) {
					options.logger.error({ err, jobId: job.id, topic: job.topic }, "job could not run");
					dead.push(job);
				} finally {
					// a retry already took the id
					if (entries.get(job.id) === entry) entries.delete(job.id);
					settleKey(job, status);
					resolve();
				}
			}, delayMs);
		});
		pending.add(run);
		void run.then(() => pending.delete(run));
	};

	return {
		name: "inline",
		dead,
		async send(jobs) {
			for (const { job, delayMs } of jobs) schedule(job, delayMs);
		},
		async sendUnique({ job, delayMs }, { key, ttlMs = 0 }) {
			const k = keyOf(job.topic, key);
			const held = keys.get(k);
			if (held && (held.until === undefined || held.until > Date.now())) return held.id;
			keys.set(k, { id: job.id, ttlMs });
			schedule(job, delayMs);
			return job.id;
		},
		async cancel(jobId) {
			const entry = entries.get(jobId);
			if (!entry) return false;
			if (entry.timer) {
				clearTimeout(entry.timer);
				entries.delete(jobId);
				settleKey(entry.job, "cancelled");
				entry.finish();
			} else entry.controller?.abort(new JobCancelledError(`Job ${jobId} was cancelled`));
			return true;
		},
		async consume() {
			// jobs already run where they're sent
			return async () => {};
		},
		async drain() {
			while (pending.size > 0) await Promise.all([...pending]);
		},
	};
}
