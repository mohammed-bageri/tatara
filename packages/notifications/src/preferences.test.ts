import { type AuthEnv, principalMiddleware } from "@tatara/auth";
import { createApp, type HttpEnv, handleErrors } from "@tatara/http";
import { createJobs, inlineDriver } from "@tatara/jobs";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	createNotificationPreferences,
	createNotifier,
	defineNotification,
	defineNotificationCategory,
	inQuietHours,
	memoryNotificationPreferenceStore,
	memoryNotificationStore,
	type NotificationPreferences,
	nextDigestAt,
} from "./index.ts";
import { notificationRoutes } from "./routes.ts";

const logger = pino({ level: "silent" });

const billing = defineNotificationCategory({
	name: "billing",
	description: "Invoices and payments",
	channels: ["in-app", "email"],
});
const security = defineNotificationCategory({
	name: "security",
	description: "Sign-ins and access",
	channels: ["in-app", "email", "sms"],
	urgency: "urgent",
	required: true,
});
const updates = defineNotificationCategory({
	name: "updates",
	description: "Replies to your questions",
	channels: ["email"],
	digest: "when-held",
});

const invoicePaid = defineNotification({
	name: "billing.invoice-paid",
	description: "An invoice was paid",
	category: billing,
	schema: z.object({ invoice: z.string(), urgent: z.boolean().optional() }),
	channels: ["in-app", "email", "push"],
	urgency: (data) => (data.urgent ? "urgent" : "normal"),
	inApp: ({ invoice }) => ({ title: `Invoice ${invoice} paid` }),
	email: ({ invoice }) => ({ subject: `Invoice ${invoice} paid`, text: `Paid ${invoice}` }),
	push: ({ invoice }) => ({ title: `Invoice ${invoice} paid` }),
});
const signIn = defineNotification({
	name: "security.sign-in",
	description: "A new sign-in",
	category: security,
	schema: z.object({ device: z.string() }),
	channels: ["email", "sms"],
	email: ({ device }) => ({ subject: `New sign-in: ${device}`, text: device }),
	sms: ({ device }) => `New sign-in: ${device}`,
});
const answered = defineNotification({
	name: "help.answered",
	description: "Your question was answered",
	category: updates,
	schema: z.object({ question: z.string() }),
	channels: ["email"],
	email: ({ question }) => ({ subject: `Answered: ${question}`, text: question }),
});
const notifications = [invoicePaid, signIn, answered] as const;

const prefs = (over: Partial<NotificationPreferences> = {}): NotificationPreferences => ({
	channels: {},
	quietHours: null,
	timezone: "UTC",
	digest: "off",
	digestHour: 8,
	...over,
});

describe("quiet hours and digest times", () => {
	it("read the user's clock, wrapping past midnight", () => {
		const quiet = { start: "22:00", end: "08:00" };
		// 20:30 UTC is 23:30 in Riyadh
		expect(inQuietHours(new Date("2026-12-02T20:30:00Z"), quiet, "Asia/Riyadh")).toBe(true);
		expect(inQuietHours(new Date("2026-12-02T20:30:00Z"), quiet, "UTC")).toBe(false);
		expect(inQuietHours(new Date("2026-12-02T05:00:00Z"), quiet, "Asia/Riyadh")).toBe(false);
		expect(
			inQuietHours(new Date("2026-12-02T05:00:00Z"), { start: "09:00", end: "09:00" }, "UTC"),
		).toBe(false);
	});

	it("put a daily digest at the user's hour and an hourly one at the next hour", () => {
		const now = new Date("2026-12-02T10:15:00Z");
		expect(
			nextDigestAt(now, prefs({ digest: "daily", timezone: "Asia/Riyadh" })).toISOString(),
		).toBe("2026-12-03T05:00:00.000Z");
		expect(nextDigestAt(now, prefs({ digest: "hourly" })).toISOString()).toBe(
			"2026-12-02T11:00:00.000Z",
		);
		// across a DST change: 08:00 in Berlin is 07:00 UTC in winter
		expect(
			nextDigestAt(
				new Date("2026-10-24T12:00:00Z"),
				prefs({ digest: "daily", timezone: "Europe/Berlin" }),
			).toISOString(),
		).toBe("2026-10-25T07:00:00.000Z");
	});
});

describe("preferences", () => {
	const service = () =>
		createNotificationPreferences({
			notifications,
			store: memoryNotificationPreferenceStore(),
			defaults: { timezone: "Asia/Riyadh" },
		});
	const at = new Date("2026-12-02T20:30:00Z"); // 23:30 in Riyadh
	const quiet = prefs({ quietHours: { start: "22:00", end: "08:00" }, timezone: "Asia/Riyadh" });

	it("lists each category with its channels, defaults filled in", async () => {
		const view = await service().view("o1", "u1");
		expect(view.timezone).toBe("Asia/Riyadh");
		expect(view.categories.find((c) => c.name === "billing")).toEqual({
			name: "billing",
			description: "Invoices and payments",
			required: false,
			channels: { "in-app": true, email: true, push: false },
		});
	});

	it("skips a channel the user switched off, and one the category leaves off", async () => {
		const p = service();
		const off = prefs({ channels: { billing: { email: false } } });
		const decide = (channel: "email" | "push") =>
			p.decide(off, { definition: invoicePaid, channel, data: { invoice: "1" }, now: at }).action;
		expect(decide("email")).toBe("skip");
		expect(decide("push")).toBe("skip");
	});

	it("holds non-urgent channels until quiet hours end, and lets urgent ones through", () => {
		const p = service();
		const held = p.decide(quiet, {
			definition: invoicePaid,
			channel: "email",
			data: { invoice: "1" },
			now: at,
		});
		expect(held).toEqual({
			action: "defer",
			until: new Date("2026-12-03T05:00:00Z"),
			digest: false,
		});
		expect(
			p.decide(quiet, {
				definition: invoicePaid,
				channel: "in-app",
				data: { invoice: "1" },
				now: at,
			}),
		).toEqual({ action: "send" });
		expect(
			p.decide(quiet, {
				definition: invoicePaid,
				channel: "email",
				data: { invoice: "1", urgent: true },
				now: at,
			}),
		).toEqual({ action: "send" });
		expect(
			p.decide(quiet, { definition: signIn, channel: "sms", data: { device: "x" }, now: at }),
		).toEqual({ action: "send" });
	});

	it("puts non-urgent email in the digest, and a when-held one only when quiet hours hold it", () => {
		const p = service();
		const daily = prefs({ digest: "daily", timezone: "Asia/Riyadh" });
		const noon = new Date("2026-12-02T09:00:00Z");
		expect(
			p.decide(daily, {
				definition: invoicePaid,
				channel: "email",
				data: { invoice: "1" },
				now: noon,
			}),
		).toEqual({ action: "defer", until: new Date("2026-12-03T05:00:00Z"), digest: true });
		expect(
			p.decide(daily, {
				definition: answered,
				channel: "email",
				data: { question: "q" },
				now: noon,
			}),
		).toEqual({ action: "send" });
		expect(
			p.decide(quiet, { definition: answered, channel: "email", data: { question: "q" }, now: at }),
		).toEqual({ action: "defer", until: new Date("2026-12-03T05:00:00Z"), digest: true });
	});

	it("refuses an unknown category, a required one switched off and a bad timezone, saving nothing", async () => {
		const p = service();
		await expect(
			p.update("o1", "u1", { channels: { nope: { email: true } } }),
		).rejects.toMatchObject({
			code: "NOTIFICATION_CATEGORY_UNKNOWN",
		});
		await expect(
			p.update("o1", "u1", { channels: { security: { sms: false } } }),
		).rejects.toMatchObject({
			code: "NOTIFICATION_CATEGORY_REQUIRED",
		});
		await expect(
			p.update("o1", "u1", { channels: { billing: { sms: true } } }),
		).rejects.toMatchObject({
			code: "NOTIFICATION_CHANNEL_UNKNOWN",
		});
		await expect(p.update("o1", "u1", { timezone: "Mars/Olympus" })).rejects.toMatchObject({
			code: "NOTIFICATION_TIMEZONE_INVALID",
		});
		expect(await p.store.get("o1", "u1")).toBeNull();
		const saved = await p.update("o1", "u1", {
			channels: { billing: { push: true } },
			digest: "hourly",
		});
		expect(saved.digest).toBe("hourly");
		expect(saved.categories.find((c) => c.name === "billing")?.channels.push).toBe(true);
	});

	it("refuses two categories with one name", () => {
		const twin = defineNotification({
			...answered,
			name: "help.other",
			category: defineNotificationCategory({ ...updates }),
		});
		expect(() =>
			createNotificationPreferences({
				notifications: [answered, twin],
				store: memoryNotificationPreferenceStore(),
			}),
		).toThrow(/Two notification categories/);
	});
});

function setup(clock: { now: Date }) {
	const store = memoryNotificationStore();
	const preferenceStore = memoryNotificationPreferenceStore();
	const preferences = createNotificationPreferences({ notifications, store: preferenceStore });
	const emails: { to: string; subject: string; text: string }[] = [];
	const pushes: string[] = [];
	// biome-ignore lint/suspicious/noExplicitAny: the consumers are wired in below
	let consumers: any[] = [];
	const driver = inlineDriver({ consumers: async () => consumers, logger, retryDelay: () => 0 });
	const jobs = createJobs({ driver });
	const asked: string[] = [];
	const notifier = createNotifier({
		notifications,
		store,
		enqueue: jobs.enqueue as never,
		recipients: {
			async role() {
				return [];
			},
			async permission() {
				return [];
			},
		},
		async contact(userId) {
			return { email: `${userId}@x` };
		},
		email: {
			async send(message) {
				emails.push({ to: message.to, subject: message.subject, text: message.text });
			},
		},
		push: {
			async send(_tokens, content) {
				pushes.push(content.title);
				return { invalidTokens: [] };
			},
		},
		allow({ userId, channel }) {
			asked.push(`${userId}:${channel}`);
			return userId !== "blocked";
		},
		preferences,
		now: () => clock.now,
		logger,
	});
	consumers = [...notifier.consumers];
	return { notifier, store, preferences, preferenceStore, emails, pushes, driver, asked };
}

describe("notify with preferences", () => {
	it("holds a push through quiet hours and sends it once they end", async () => {
		const clock = { now: new Date("2026-12-02T23:30:00Z") };
		const t = setup(clock);
		await t.store.addPushToken("u1", "tok", null);
		await t.preferences.update("o1", "u1", {
			quietHours: { start: "22:00", end: "08:00" },
			channels: { billing: { push: true } },
		});
		await t.notifier.notify({
			orgId: "o1",
			to: { user: "u1" },
			notification: "billing.invoice-paid",
			data: { invoice: "7" },
		});
		await t.driver.drain();
		expect(t.pushes).toEqual([]);
		expect(t.emails).toEqual([]);
		expect(t.preferenceStore.deferred.map((d) => d.channel).sort()).toEqual(["email", "push"]);
		// the inbox doesn't wait
		expect(await t.store.unreadCount("o1", "u1")).toBe(1);

		expect(await t.notifier.release({ now: new Date("2026-12-03T07:59:00Z") })).toBe(0);
		clock.now = new Date("2026-12-03T08:00:00Z");
		expect(await t.notifier.release()).toBe(2);
		await t.driver.drain();
		expect(t.pushes).toEqual(["Invoice 7 paid"]);
		expect(t.emails.map((e) => e.subject)).toEqual(["Invoice 7 paid"]);
		expect(t.preferenceStore.deferred).toEqual([]);
		expect(await t.store.unreadCount("o1", "u1")).toBe(1);
	});

	it("sends a user's held emails as one digest, once", async () => {
		const clock = { now: new Date("2026-12-02T10:15:00Z") };
		const t = setup(clock);
		await t.preferences.update("o1", "u1", { digest: "hourly" });
		for (const invoice of ["1", "2"])
			await t.notifier.notify({
				orgId: "o1",
				to: { users: ["u1", "u2"] },
				notification: "billing.invoice-paid",
				data: { invoice },
			});
		await t.driver.drain();
		// u2 has no digest: each email at once
		expect(t.emails.map((e) => `${e.to} ${e.subject}`)).toEqual([
			"u2@x Invoice 1 paid",
			"u2@x Invoice 2 paid",
		]);
		clock.now = new Date("2026-12-02T11:00:00Z");
		const due = await t.preferenceStore.due(clock.now, 10);
		expect(await t.notifier.release()).toBe(2);
		await t.driver.drain();
		const digest = t.emails.slice(2);
		expect(digest).toHaveLength(1);
		expect(digest[0]).toMatchObject({ to: "u1@x", subject: "2 notifications" });
		expect(digest[0]?.text).toContain("Paid 1");
		expect(digest[0]?.text).toContain("Paid 2");

		// released twice (a crash before remove): the channel claims keep it to one email
		for (const item of due) await t.preferenceStore.defer(item);
		await t.notifier.release();
		await t.driver.drain();
		expect(t.emails).toHaveLength(3);
	});

	it("still asks allow first, and lets an urgent notification through quiet hours", async () => {
		const clock = { now: new Date("2026-12-02T23:30:00Z") };
		const t = setup(clock);
		await t.preferences.update("o1", "u1", { quietHours: { start: "22:00", end: "08:00" } });
		await t.notifier.notify({
			orgId: "o1",
			to: { users: ["u1", "blocked"] },
			notification: "billing.invoice-paid",
			data: { invoice: "9", urgent: true },
		});
		await t.driver.drain();
		expect(t.emails.map((e) => e.to)).toEqual(["u1@x"]);
		expect(t.asked).toContain("blocked:email");
		expect(t.preferenceStore.deferred).toEqual([]);
	});
});

describe("the routes", () => {
	interface Env extends HttpEnv {
		Variables: HttpEnv["Variables"] & AuthEnv["Variables"];
	}

	function app() {
		const store = memoryNotificationStore();
		const preferences = createNotificationPreferences({
			notifications,
			store: memoryNotificationPreferenceStore(),
		});
		const http = createApp<Env>({
			logger,
			cors: { origins: [] },
			bodyLimitBytes: 10_000,
			defaults: { principal: null },
		});
		http.use(
			principalMiddleware<Env>([
				(c) => {
					const user = c.req.header("x-user");
					return user ? { userId: user, orgId: "o1", roles: [], kind: "user", claims: {} } : null;
				},
			]),
		);
		http.route("/notifications", notificationRoutes<Env>({ store, preferences }));
		handleErrors(http);
		return { http, store };
	}
	const call = (http: ReturnType<typeof app>["http"], path: string, init: RequestInit = {}) =>
		http.request(`/notifications${path}`, {
			...init,
			headers: { "x-user": "u1", "content-type": "application/json", ...init.headers },
		});

	it("serves the inbox and needs a signed-in user", async () => {
		const { http, store } = app();
		await store.claim({
			id: "n1",
			orgId: "o1",
			userId: "u1",
			name: "billing.invoice-paid",
			inApp: { title: "Paid" },
			idempotencyKey: "k1",
		});
		const list = await call(http, "");
		expect(list.status).toBe(200);
		expect(((await list.json()) as { data: { title: string }[] }).data.map((n) => n.title)).toEqual(
			["Paid"],
		);
		expect((await http.request("/notifications/unread-count")).status).toBe(401);
	});

	it("gets and changes the caller's preferences, refusing a required category switched off", async () => {
		const { http } = app();
		const patched = await call(http, "/preferences", {
			method: "PATCH",
			body: JSON.stringify({
				channels: { billing: { email: false } },
				quietHours: { start: "22:00", end: "07:00" },
				timezone: "Europe/Berlin",
			}),
		});
		expect(patched.status).toBe(200);
		const got = (await (await call(http, "/preferences")).json()) as {
			data: { timezone: string; categories: { name: string; channels: Record<string, boolean> }[] };
		};
		expect(got.data.timezone).toBe("Europe/Berlin");
		expect(got.data.categories.find((c) => c.name === "billing")?.channels.email).toBe(false);
		const refused = await call(http, "/preferences", {
			method: "PATCH",
			body: JSON.stringify({ channels: { security: { email: false } } }),
		});
		expect(refused.status).toBe(400);
		expect(((await refused.json()) as { code: string }).code).toBe(
			"NOTIFICATION_CATEGORY_REQUIRED",
		);
		const bad = await call(http, "/preferences", {
			method: "PATCH",
			body: JSON.stringify({ quietHours: { start: "25:00", end: "07:00" } }),
		});
		expect(bad.status).toBe(400);
	});
});
