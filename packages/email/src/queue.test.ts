import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
	createEmailQueue,
	createSuppressionList,
	createUnsubscribeTokens,
	defineEmail,
	definitionRenderer,
	type EmailMessage,
	type EmailQueueOptions,
	hashVariables,
	memoryEmailQueueStore,
	memorySuppressionStore,
	messageVariables,
	renderMessage,
	runEmailQueue,
} from "./index.ts";

const logger = pino({ level: "silent" });

function setup(overrides: Partial<EmailQueueOptions> = {}) {
	const store = memoryEmailQueueStore();
	const suppressionStore = memorySuppressionStore();
	const suppressions = createSuppressionList(suppressionStore);
	const sent: EmailMessage[] = [];
	const mailer = {
		send: vi.fn(async (m: EmailMessage): Promise<{ id: string | null }> => {
			sent.push(m);
			return { id: `<msg-${sent.length}@mg>` };
		}),
	};
	let clock = new Date("2026-01-01T10:00:00Z");
	const queue = createEmailQueue({
		store,
		mailer,
		suppressions,
		render: (job, { unsubscribeUrl }) =>
			job.templateKey === "missing"
				? null
				: {
						subject: `Hi ${String(job.variables.name)}`,
						html: `<p>${job.language}</p>${unsubscribeUrl ? `<a>${unsubscribeUrl}</a>` : ""}`,
						text: "Hello",
					},
		logger,
		now: () => clock,
		...overrides,
	});
	return {
		store,
		suppressions,
		suppressionStore,
		mailer,
		sent,
		queue,
		advance: (ms: number) => {
			clock = new Date(clock.getTime() + ms);
		},
	};
}

const input = (extra: Record<string, unknown> = {}) => ({
	orgId: "org-1",
	templateKey: "welcome",
	recipient: "ada@example.com",
	variables: { name: "Ada" },
	idempotencyKey: "welcome:ada",
	...extra,
});

describe("the email queue", () => {
	it("queues once per idempotency key", async () => {
		const { queue, store } = setup();
		const first = await queue.enqueue(input());
		expect(first.status).toBe("created");
		expect(await queue.enqueue(input())).toEqual({ status: "exists" });
		expect(store.jobs.size).toBe(1);
	});

	it("sends due jobs with the job id variable, logs them and marks them sent", async () => {
		const { queue, store, sent } = setup({ jobIdVariable: "sana_job_id" });
		const r = await queue.enqueue(input({ language: "ar", replyTo: "hr@example.com" }));
		const jobId = r.status === "created" ? r.jobId : "";
		expect(await queue.process()).toEqual({ processed: 1, failed: 0 });
		expect(sent[0]).toMatchObject({
			to: "ada@example.com",
			subject: "Hi Ada",
			html: "<p>ar</p>",
			text: "Hello",
			replyTo: "hr@example.com",
			variables: { sana_job_id: jobId },
		});
		expect(store.jobs.get(jobId)).toMatchObject({ status: "sent", attempts: 1 });
		expect(store.sendLog[0]).toMatchObject({
			jobId,
			status: "sent",
			providerMessageId: "<msg-1@mg>",
			subject: "Hi Ada",
		});
		expect(await queue.status("welcome:ada")).toEqual({
			status: "sent",
			attempts: 1,
			lastError: null,
		});
	});

	it("waits for scheduledFor and uses the subject override", async () => {
		const { queue, sent, advance } = setup();
		await queue.enqueue(
			input({ scheduledFor: new Date("2026-01-01T11:00:00Z"), subjectOverride: "Reminder" }),
		);
		expect((await queue.process()).processed).toBe(0);
		advance(60 * 60 * 1000);
		await queue.process();
		expect(sent[0]?.subject).toBe("Reminder");
	});

	it("retries with backoff, then fails for good and logs the failure", async () => {
		const { queue, store, mailer, advance } = setup({ maxAttempts: 2, backoffMs: [1000] });
		mailer.send.mockRejectedValue(new Error("Mailgun answered 500"));
		await queue.enqueue(input());
		expect(await queue.process()).toEqual({ processed: 0, failed: 1 });
		const [job] = [...store.jobs.values()];
		expect(job).toMatchObject({
			status: "pending",
			attempts: 1,
			lastError: "Mailgun answered 500",
		});
		expect((await queue.process()).failed).toBe(0); // not due yet
		advance(1000);
		await queue.process();
		expect([...store.jobs.values()][0]).toMatchObject({ status: "failed", attempts: 2 });
		expect(store.sendLog).toMatchObject([
			{ status: "failed", errorMessage: "Mailgun answered 500" },
		]);
	});

	it("fails a job whose template is unknown", async () => {
		const { queue, store } = setup({ maxAttempts: 1 });
		await queue.enqueue(input({ templateKey: "missing" }));
		await queue.process();
		expect([...store.jobs.values()][0]).toMatchObject({
			status: "failed",
			lastError: "Template not found: missing",
		});
	});

	it("cancels a job whose recipient is suppressed, without sending", async () => {
		const { queue, store, suppressions, mailer } = setup();
		await queue.enqueue(input());
		await suppressions.suppress({ orgId: "org-1", address: "ADA@example.com ", reason: "bounced" });
		await queue.process();
		expect(mailer.send).not.toHaveBeenCalled();
		expect([...store.jobs.values()][0]).toMatchObject({
			status: "cancelled",
			lastError: "suppressed: bounced",
		});
	});

	it("adds the unsubscribe link, its text and the one-click headers", async () => {
		const tokens = createUnsubscribeTokens({ secret: "s3cret" });
		const { queue, sent } = setup({
			unsubscribe: {
				tokens,
				urls: async (job, token) => ({
					page: `https://app/unsubscribe/${token}?lang=${job.language}`,
					oneClick: `https://api/email/unsubscribe/${token}`,
				}),
			},
		});
		const r = await queue.enqueue(input({ unsubscribeLink: true, language: "ar" }));
		await queue.process();
		const token = tokens.sign(r.status === "created" ? r.jobId : "");
		expect(sent[0]?.html).toContain(`https://app/unsubscribe/${token}?lang=ar`);
		expect(sent[0]?.text).toBe(`Hello\n\nإلغاء الاشتراك: https://app/unsubscribe/${token}?lang=ar`);
		expect(sent[0]?.headers).toEqual({
			"List-Unsubscribe": `<https://api/email/unsubscribe/${token}>`,
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		});
	});

	it("refuses an unsubscribe link without the unsubscribe option", async () => {
		const { queue } = setup();
		await expect(queue.enqueue(input({ unsubscribeLink: true }))).rejects.toThrow(/unsubscribe/);
	});

	it("holds, releases, drops and discards", async () => {
		const { queue, store, sent } = setup();
		const a = await queue.hold(input({ idempotencyKey: "a" }));
		const b = await queue.hold(input({ idempotencyKey: "b" }));
		const c = await queue.hold(
			input({ idempotencyKey: "c", entityType: "session", entityId: "s1" }),
		);
		const id = (r: typeof a) => (r.status === "created" ? r.jobId : "");
		await queue.process();
		expect(sent).toHaveLength(0);
		expect(await queue.release([id(a)])).toBe(1);
		expect(await queue.drop([id(b)])).toBe(1);
		expect(await queue.discard({ entityType: "session", entityId: "s1" })).toBe(1);
		await queue.process();
		expect(sent).toHaveLength(1);
		expect(store.jobs.get(id(b))?.status).toBe("cancelled");
		expect(store.jobs.has(id(c))).toBe(false);
		// discarded: the key is free again
		expect((await queue.hold(input({ idempotencyKey: "c" }))).status).toBe("created");
		expect(await queue.release([])).toBe(0);
	});

	it("cancels unsent emails by key or entity, never sent ones", async () => {
		const { queue, store } = setup();
		await queue.enqueue(input({ idempotencyKey: "k1", entityType: "offer", entityId: "o1" }));
		await queue.hold(input({ idempotencyKey: "k2", entityType: "offer", entityId: "o1" }));
		await queue.enqueue(input({ idempotencyKey: "k3" }));
		expect(await queue.cancel({ entityType: "offer", entityId: "o1" })).toBe(2);
		await queue.process();
		expect(await queue.cancel({ idempotencyKey: "k3" })).toBe(0);
		expect([...store.jobs.values()].map((j) => j.status).sort()).toEqual([
			"cancelled",
			"cancelled",
			"sent",
		]);
	});

	it("skips a process call while one is running", async () => {
		const { queue, mailer } = setup();
		let finish!: () => void;
		mailer.send.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = () => resolve({ id: null });
				}),
		);
		await queue.enqueue(input());
		const first = queue.process();
		await vi.waitFor(() => expect(finish).toBeDefined());
		expect(await queue.process()).toEqual({ processed: 0, failed: 0, skipped: true });
		finish();
		expect(await first).toEqual({ processed: 1, failed: 0 });
	});
});

describe("leases", () => {
	const MIN = 60_000;
	const store = () => memoryEmailQueueStore();
	type Store = ReturnType<typeof store>;
	// one worker process; `dies` makes its send hang forever, like a process killed mid-send
	function worker(s: Store, at: string, opts: { dies?: boolean; maxAttempts?: number } = {}) {
		const send = vi.fn(
			(): Promise<{ id: string | null }> =>
				opts.dies ? new Promise(() => {}) : Promise.resolve({ id: "<ok>" }),
		);
		const queue = createEmailQueue({
			store: s,
			mailer: { send },
			render: () => ({ subject: "s", text: "t" }),
			leaseMs: 5 * MIN,
			...(opts.maxAttempts ? { maxAttempts: opts.maxAttempts } : {}),
			logger,
			now: () => new Date(at),
		});
		return { queue, send };
	}
	async function dieMidSend(s: Store, at: string) {
		const w = worker(s, at, { dies: true });
		void w.queue.process();
		await vi.waitFor(() => expect(w.send).toHaveBeenCalledTimes(1));
	}

	it("reclaims a job whose worker died once the lease is over, counting the attempt", async () => {
		const s = store();
		await worker(s, "2026-01-01T10:00:00Z").queue.enqueue(input());
		await dieMidSend(s, "2026-01-01T10:00:00Z");
		const [job] = [...s.jobs.values()];
		expect(job).toMatchObject({ status: "processing", attempts: 0 });
		expect(job?.claimedUntil?.toISOString()).toBe("2026-01-01T10:05:00.000Z");

		const early = worker(s, "2026-01-01T10:04:59Z");
		expect(await early.queue.process()).toEqual({ processed: 0, failed: 0 });
		expect(early.send).not.toHaveBeenCalled();

		const late = worker(s, "2026-01-01T10:05:01Z");
		expect(await late.queue.process()).toEqual({ processed: 1, failed: 0 });
		expect(late.send).toHaveBeenCalledTimes(1);
		expect(s.jobs.get(job!.id)).toMatchObject({ status: "sent", attempts: 2, claimedUntil: null });
	});

	it("fails a job for good after maxAttempts crashes, without sending it again", async () => {
		const s = store();
		await worker(s, "2026-01-01T10:00:00Z", { maxAttempts: 3 }).queue.enqueue(input());
		await dieMidSend(s, "2026-01-01T10:00:00Z");
		await dieMidSend(s, "2026-01-01T10:06:00Z");
		await dieMidSend(s, "2026-01-01T10:12:00Z");
		const last = worker(s, "2026-01-01T10:18:00Z");
		expect(await last.queue.process()).toEqual({ processed: 0, failed: 1 });
		expect(last.send).not.toHaveBeenCalled();
		expect([...s.jobs.values()][0]).toMatchObject({
			status: "failed",
			attempts: 3,
			claimedUntil: null,
		});
		expect(s.sendLog).toMatchObject([
			{ status: "failed", errorMessage: expect.stringMatching(/lease expired/) },
		]);
		expect(await last.queue.process()).toEqual({ processed: 0, failed: 0 });
	});

	it("refuses a lease that isn't positive", () => {
		expect(() => setup({ leaseMs: 0 })).toThrow(/leaseMs/);
	});
});

describe("definitionRenderer", () => {
	const welcome = defineEmail({
		name: "users.welcome",
		schema: z.object({ name: z.string() }),
		render: ({ name }) => ({ subject: "Welcome", text: `Hi ${name}`, html: `<p>Hi ${name}</p>` }),
	});

	it("renders the job's template through the layout, null for an unknown one", async () => {
		const render = definitionRenderer([welcome], { layout: (html) => `<main>${html}</main>` });
		const { queue, sent } = setup({ render });
		await queue.enqueue(input({ templateKey: "users.welcome" }));
		await queue.process();
		expect(sent[0]).toMatchObject({ subject: "Welcome", html: "<main><p>Hi Ada</p></main>" });
		const job = { templateKey: "other", variables: {}, language: "en" };
		expect(await render(job as never, {})).toBeNull();
	});
});

describe("after a successful send", () => {
	it("logs a failed status update and neither retries nor resends", async () => {
		const { queue, store, mailer, advance } = setup();
		const update = store.update.bind(store);
		vi.spyOn(store, "update").mockImplementation(async (id, patch, lease) => {
			if (patch.status === "sent") throw new Error("connection lost");
			return update(id, patch, lease);
		});
		await queue.enqueue(input());
		expect(await queue.process()).toEqual({ processed: 1, failed: 0 });
		expect([...store.jobs.values()][0]?.status).toBe("processing");
		expect(store.sendLog).toHaveLength(1);
		// past the first retry's backoff, within the lease
		advance(2 * 60 * 1000);
		await queue.process();
		expect(mailer.send).toHaveBeenCalledTimes(1);
	});

	it("logs a failed send-log write and neither retries nor resends", async () => {
		const { queue, store, mailer, advance } = setup();
		vi.spyOn(store, "log").mockRejectedValue(new Error("connection lost"));
		await queue.enqueue(input());
		expect(await queue.process()).toEqual({ processed: 1, failed: 0 });
		expect([...store.jobs.values()][0]?.status).toBe("sent");
		advance(60 * 60 * 1000);
		await queue.process();
		expect(mailer.send).toHaveBeenCalledTimes(1);
	});
});

describe("suppression reasons", () => {
	const unsubscribe: EmailQueueOptions["unsubscribe"] = {
		tokens: createUnsubscribeTokens({ secret: "s3cret" }),
		urls: async (_job, token) => ({
			page: `https://app/u/${token}`,
			oneClick: `https://api/u/${token}`,
		}),
	};

	it("an unsubscribe cancels only jobs with an unsubscribe link", async () => {
		const { queue, store, sent, suppressions } = setup({ unsubscribe });
		await suppressions.suppress({
			orgId: "org-1",
			address: "ada@example.com",
			reason: "unsubscribed",
		});
		await queue.enqueue(input({ idempotencyKey: "digest", unsubscribeLink: true }));
		await queue.enqueue(input({ idempotencyKey: "reset" }));
		await queue.process();
		const byKey = new Map([...store.jobs.values()].map((j) => [j.idempotencyKey, j.status]));
		expect(byKey).toEqual(
			new Map([
				["digest", "cancelled"],
				["reset", "sent"],
			]),
		);
		expect(sent).toHaveLength(1);
	});

	it.each(["bounced", "complained"] as const)("%s cancels every job", async (reason) => {
		const { queue, store, sent, suppressions } = setup({ unsubscribe });
		await suppressions.suppress({ orgId: "org-1", address: "ada@example.com", reason });
		await queue.enqueue(input({ idempotencyKey: "digest", unsubscribeLink: true }));
		await queue.enqueue(input({ idempotencyKey: "reset" }));
		await queue.process();
		expect([...store.jobs.values()].map((j) => j.status)).toEqual(["cancelled", "cancelled"]);
		expect(sent).toHaveLength(0);
	});
});

describe("leases", () => {
	const LEASE = 60_000;

	/** two workers on one store and clock; `during(worker, to)` runs inside each send */
	function workers(during: (worker: "a" | "b", to: string) => Promise<void> = async () => {}) {
		const store = memoryEmailQueueStore();
		let clock = new Date("2026-01-01T10:00:00Z");
		const sends: { worker: "a" | "b"; to: string }[] = [];
		const make = (worker: "a" | "b") =>
			createEmailQueue({
				store,
				mailer: {
					send: async (m: EmailMessage) => {
						sends.push({ worker, to: String(m.to) });
						await during(worker, String(m.to));
						return { id: `<${worker}-${sends.length}>` };
					},
				},
				render: () => ({ subject: "Hi", text: "Hello" }),
				leaseMs: LEASE,
				logger,
				now: () => clock,
			});
		const advance = (ms: number) => {
			clock = new Date(clock.getTime() + ms);
		};
		const enqueue = async (n: number) => {
			for (let i = 1; i <= n; i++)
				await a.enqueue(input({ recipient: `u${i}@example.com`, idempotencyKey: `k${i}` }));
		};
		const a = make("a");
		const b = make("b");
		return { store, sends, a, b, advance, enqueue };
	}

	it("renews the lease of the batch's later jobs, so another worker can't reclaim them", async () => {
		const w = workers(async (worker) => {
			if (worker !== "a") return;
			w.advance(0.4 * LEASE);
			await w.b.process();
		});
		await w.enqueue(4);
		expect(await w.a.process()).toEqual({ processed: 4, failed: 0 });
		expect(w.sends.map((s) => s.worker)).toEqual(["a", "a", "a", "a"]);
		expect([...w.store.jobs.values()].map((j) => [j.status, j.attempts])).toEqual(
			Array(4).fill(["sent", 1]),
		);
	});

	it("a worker whose job was reclaimed doesn't send it again", async () => {
		const w = workers(async (worker, to) => {
			// worker a stalls on its first job past the lease; b reclaims the batch meanwhile
			if (worker === "a" && to === "u1@example.com") {
				w.advance(2 * LEASE);
				await w.b.process();
			}
		});
		await w.enqueue(2);
		await w.a.process();
		const sendsTo = (to: string) => w.sends.filter((s) => s.to === to).map((s) => s.worker);
		// u1 was mid-send at a when b took it: at-least-once; u2 a never started, so b alone sends it
		expect(sendsTo("u1@example.com")).toEqual(["a", "b"]);
		expect(sendsTo("u2@example.com")).toEqual(["b"]);
	});

	it("a worker whose job was reclaimed doesn't overwrite the new owner's status", async () => {
		const w = workers(async (worker) => {
			if (worker !== "a") return;
			w.advance(2 * LEASE);
			await w.b.process();
			throw new Error("timeout");
		});
		await w.enqueue(1);
		await w.a.process();
		w.advance(60 * 60 * 1000);
		await w.a.process();
		const [job] = [...w.store.jobs.values()];
		expect(job).toMatchObject({ status: "sent", attempts: 2, lastError: null });
		expect(w.sends.map((s) => s.worker)).toEqual(["a", "b"]);
		expect(w.store.sendLog.map((e) => e.status)).toEqual(["sent"]);
	});
});

describe("pre-rendered messages", () => {
	it("send their content, headers, tags and priority, with the unsubscribe link in both parts", async () => {
		const tokens = createUnsubscribeTokens({ secret: "s3cret" });
		const { queue, sent } = setup({
			render: (job, context) => renderMessage(job, context),
			unsubscribe: {
				tokens,
				urls: async (_job, token) => ({
					page: `https://a/u/${token}`,
					oneClick: `https://a/u/${token}`,
				}),
			},
		});
		await queue.enqueue(
			input({
				templateKey: "message",
				unsubscribeLink: true,
				variables: messageVariables({
					subject: "Hi",
					text: "Hello",
					html: "<html><body><p>Hello</p></body></html>",
					headers: { "X-Kind": "digest" },
					tags: ["digest"],
					priority: true,
				}),
			}),
		);
		await queue.process();
		expect(sent[0]).toMatchObject({ subject: "Hi", tags: ["digest"], priority: true });
		expect(sent[0]?.headers).toMatchObject({
			"X-Kind": "digest",
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		});
		expect(sent[0]?.html).toMatch(
			/<p>Hello<\/p><p[^>]*><a href="https:\/\/a\/u\/[^"]+">Unsubscribe<\/a><\/p><\/body>/,
		);
		expect(sent[0]?.text).toMatch(/^Hello\n\nUnsubscribe: https:\/\/a\/u\//);
	});

	it("leave template jobs to the template renderer", () => {
		const job = { variables: { name: "Ada" }, language: "en" } as never;
		expect(renderMessage(job)).toBeNull();
	});
});

describe("runEmailQueue", () => {
	it("processes on an interval and stop waits for the run in progress", async () => {
		vi.useFakeTimers();
		try {
			let finish = () => {};
			const process = vi.fn(
				() =>
					new Promise<{ processed: number; failed: number }>((r) => {
						finish = () => r({ processed: 1, failed: 0 });
					}),
			);
			const runner = runEmailQueue({ process }, { intervalMs: 1000, logger });
			await vi.advanceTimersByTimeAsync(2500);
			// the second tick found the first run still going
			expect(process).toHaveBeenCalledTimes(1);
			let stopped = false;
			const stopping = runner.stop().then(() => {
				stopped = true;
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(stopped).toBe(false);
			finish();
			await stopping;
			await vi.advanceTimersByTimeAsync(5000);
			expect(process).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("a finished job keeps no content", () => {
	// sign-in codes and reset links travel in the variables: only the hash outlives the send
	const secret = { name: "Ada", code: "493817" };

	it("once sent, with the send log's hash still that of what was sent", async () => {
		const { queue, store } = setup();
		await queue.enqueue(input({ variables: secret }));
		await queue.process();
		const [job] = [...store.jobs.values()];
		expect(job?.status).toBe("sent");
		expect(job?.variables).toEqual({});
		expect(store.sendLog[0]?.variablesHash).toBe(hashVariables(secret));
	});

	it("once it fails for good, but not while it waits for a retry", async () => {
		const { queue, store, mailer, advance } = setup({ maxAttempts: 2, backoffMs: [1000] });
		mailer.send.mockRejectedValue(new Error("Mailgun answered 500"));
		await queue.enqueue(input({ variables: secret }));
		await queue.process();
		expect([...store.jobs.values()][0]).toMatchObject({ status: "pending", variables: secret });
		advance(1000);
		await queue.process();
		expect([...store.jobs.values()][0]?.status).toBe("failed");
		expect([...store.jobs.values()][0]?.variables).toEqual({});
		expect(store.sendLog[0]?.variablesHash).toBe(hashVariables(secret));
	});

	it("once its template turns out unknown", async () => {
		const { queue, store } = setup({ maxAttempts: 1 });
		await queue.enqueue(input({ templateKey: "missing", variables: secret }));
		await queue.process();
		expect([...store.jobs.values()][0]?.status).toBe("failed");
		expect([...store.jobs.values()][0]?.variables).toEqual({});
	});

	it("once cancelled: suppressed, dropped or cancelled by key", async () => {
		const { queue, store, suppressions } = setup();
		await queue.enqueue(input({ idempotencyKey: "suppressed", variables: secret }));
		const held = await queue.hold(input({ idempotencyKey: "dropped", variables: secret }));
		await queue.enqueue(input({ idempotencyKey: "cancelled", variables: secret }));
		await queue.cancel({ idempotencyKey: "cancelled" });
		await queue.drop([held.status === "created" ? held.jobId : ""]);
		await suppressions.suppress({ orgId: "org-1", address: "ada@example.com", reason: "bounced" });
		await queue.process();
		const jobs = [...store.jobs.values()];
		expect(jobs.map((j) => j.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
		expect(jobs.map((j) => j.variables)).toEqual([{}, {}, {}]);
	});
});
