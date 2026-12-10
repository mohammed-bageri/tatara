import { createHmac } from "node:crypto";
import { createMailgunWebhook, emailHash, memoryReplayGuard } from "@tatara/email";
import { beforeEach, describe, expect, it } from "vitest";
import { emailQueue, suppressions, unsubscribeTokens } from "#core/email/queue";
import { sendEmail, sendNotificationEmail } from "#core/email/send";
import { emailStore, suppressionStore } from "#core/email/store";
import { logger } from "#core/logging/logger";
import { api } from "#tests/helpers/api";
import { resetDatabase } from "#tests/helpers/db";

beforeEach(async () => {
	await resetDatabase();
});

const job = (key: string) => emailStore.findByIdempotencyKey(key);

describe("email delivery", () => {
	it("queues an email once per idempotency key and sends it now", async () => {
		for (let i = 0; i < 2; i++)
			await sendEmail({ to: "a@example.com", subject: "Hi", text: "Hello" }, { idempotencyKey: "hi" });
		expect(await emailQueue.status("hi")).toEqual({ status: "sent", attempts: 1, lastError: null });
	});

	it("still sends transactional mail to an unsubscribed address, but not mail with a link", async () => {
		await suppressions.suppress({ orgId: "o", address: "a@example.com", reason: "unsubscribed" });
		await sendEmail({ to: "a@example.com", subject: "Code", text: "1234" }, { orgId: "o", idempotencyKey: "code" });
		await sendNotificationEmail(
			{ to: "a@example.com", subject: "News", text: "…" },
			{ orgId: "o", idempotencyKey: "news", language: "en" },
		);
		expect((await job("code"))?.status).toBe("sent");
		// the code doesn't stay in the database once it's sent
		expect((await job("code"))?.variables).toEqual({});
		expect((await job("news"))?.status).toBe("cancelled");
	});

	it("lets a bounce replace an unsubscribe, never the reverse", async () => {
		const hash = emailHash("b@example.com");
		await suppressionStore.add({ orgId: "o", hash, reason: "unsubscribed", sourceJobId: null });
		await suppressionStore.add({ orgId: "o", hash, reason: "bounced", sourceJobId: null });
		await suppressionStore.add({ orgId: "o", hash, reason: "unsubscribed", sourceJobId: null });
		expect(await suppressionStore.find("o", [hash])).toEqual(new Map([[hash, "bounced"]]));
		await sendEmail({ to: "b@example.com", subject: "Code", text: "1234" }, { orgId: "o", idempotencyKey: "code" });
		expect((await job("code"))?.status).toBe("cancelled");
	});

	it("updates a claimed job only under the worker's lease", async () => {
		await emailQueue.hold({ orgId: "o", templateKey: "message", recipient: "c@example.com", idempotencyKey: "held" });
		const id = (await job("held"))?.id as string;
		await emailQueue.release([id]);
		const now = new Date();
		const lease = new Date(now.getTime() + 60_000);
		const [claimed] = await emailStore.claimDue(now, 10, lease);
		expect(claimed).toMatchObject({ id, status: "processing" });
		expect(claimed?.claimedUntil?.getTime()).toBe(lease.getTime());
		// a second worker finds nothing to claim
		expect(await emailStore.claimDue(now, 10, lease)).toEqual([]);
		const stale = new Date(lease.getTime() - 1);
		expect(await emailStore.update(id, { status: "sent", updatedAt: now }, stale)).toBe(false);
		expect(await emailStore.update(id, { status: "sent", updatedAt: now }, lease)).toBe(true);
		expect((await emailStore.get(id))?.status).toBe("sent");
		// a lease no longer counts once the job left "processing"
		expect(await emailStore.update(id, { status: "failed", updatedAt: now }, lease)).toBe(false);
	});

	it("unsubscribes through the signed link, and only through it", async () => {
		await sendNotificationEmail(
			{ to: "d@example.com", subject: "News", text: "…" },
			{ orgId: "o", idempotencyKey: "news", language: "en" },
		);
		const token = unsubscribeTokens.sign((await job("news"))?.id as string);
		expect((await api.get(`/api/email/unsubscribe/${token}`)).status).toBe(200);
		expect(await suppressions.reason("o", "d@example.com")).toBeNull();
		expect((await api.post(`/api/email/unsubscribe/${token}x`, {})).status).toBe(404);
		expect((await api.post(`/api/email/unsubscribe/${token}`, {})).status).toBe(200);
		expect(await suppressions.reason("o", "d@example.com")).toBe("unsubscribed");
	});

	it("turns a Mailgun hard bounce into a suppression", async () => {
		await sendEmail({ to: "e@example.com", subject: "Hi", text: "Hello" }, { orgId: "o", idempotencyKey: "hi" });
		const jobId = (await job("hi"))?.id as string;
		const signingKey = "test-signing-key";
		const webhook = createMailgunWebhook({
			signingKey,
			store: emailStore,
			suppressions,
			replay: memoryReplayGuard(),
			logger,
		});
		const timestamp = String(Math.floor(Date.now() / 1000));
		const signature = createHmac("sha256", signingKey).update(`${timestamp}tok`).digest("hex");
		const result = await webhook.handle({
			signature: { timestamp, token: "tok", signature },
			"event-data": {
				event: "failed",
				severity: "permanent",
				recipient: "e@example.com",
				"user-variables": { tatara_job_id: jobId },
			},
		});
		expect(result).toEqual({ status: 200, outcome: "suppressed" });
		expect(await suppressions.reason("o", "e@example.com")).toBe("bounced");
		// the route answers 404 until MAILGUN_WEBHOOK_SIGNING_KEY is set
		expect((await api.post("/api/email/webhooks/mailgun", {})).status).toBe(404);
	});
});
