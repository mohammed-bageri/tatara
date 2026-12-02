import type { InlineDriver } from "@tatara/jobs";
import { beforeEach, describe, expect, it } from "vitest";
import { jobs } from "#core/jobs/index";
import { notify, release } from "#modules/notifications/services/notifier";
import { notificationPreferenceStore } from "#modules/notifications/services/store";
import { api } from "#tests/helpers/api";
import { authenticate } from "#tests/helpers/auth";
import { resetDatabase } from "#tests/helpers/db";

const drain = () => (jobs.driver as InlineDriver).drain();
const hhmm = (at: Date) => at.toISOString().slice(11, 16);

type Preferences = {
	data: { categories: { name: string; channels: Record<string, boolean> }[]; quietHours: unknown };
};

beforeEach(async () => {
	await resetDatabase();
});

describe("notification preferences", () => {
	it("lists the caller's categories with defaults, and saves a change", async () => {
		const user = await authenticate();
		const before = await api.get<Preferences>("/api/notifications/preferences", { headers: user.headers });
		expect(before.status).toBe(200);
		expect(before.body.data.categories).toContainEqual(
			expect.objectContaining({ name: "account", channels: { "in-app": true, push: true } }),
		);
		const saved = await api.patch<Preferences>(
			"/api/notifications/preferences",
			{ channels: { account: { push: false } }, quietHours: { start: "22:00", end: "07:00" } },
			{ headers: user.headers },
		);
		expect(saved.status).toBe(200);
		const after = await api.get<Preferences>("/api/notifications/preferences", { headers: user.headers });
		expect(after.body.data.quietHours).toEqual({ start: "22:00", end: "07:00" });
		expect(after.body.data.categories.find((c) => c.name === "account")?.channels.push).toBe(false);
	});

	it("refuses an unknown category", async () => {
		const user = await authenticate();
		const res = await api.patch("/api/notifications/preferences", { channels: { nope: { push: false } } }, {
			headers: user.headers,
		});
		expect(res.status).toBe(400);
	});

	it("holds a push through quiet hours, keeps the inbox entry, and releases it later", async () => {
		const user = await authenticate();
		const orgId = user.orgId ?? "default";
		const now = Date.now();
		// quiet from an hour ago to two hours from now, in UTC
		const quietHours = { start: hhmm(new Date(now - 3600_000)), end: hhmm(new Date(now + 7200_000)) };
		await api.patch("/api/notifications/preferences", { quietHours, timezone: "UTC" }, { headers: user.headers });
		await notify({ orgId, to: { user: user.userId }, notification: "example.welcome", data: { name: "Ada" } });
		await drain();
		const later = new Date(now + 3 * 3600_000);
		const held = await notificationPreferenceStore.due(later, 10);
		expect(held.map((d) => d.channel)).toEqual(["push"]);
		const count = await api.get<{ data: { count: number } }>("/api/notifications/unread-count", {
			headers: user.headers,
		});
		expect(count.body.data.count).toBe(1);
		expect(await release({ now: later })).toBe(1);
		await drain();
		expect(await notificationPreferenceStore.due(later, 10)).toEqual([]);
	});
});
