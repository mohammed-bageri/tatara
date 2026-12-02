import { defineSchedule } from "@tatara/jobs";
import { release } from "#modules/notifications/services/notifier";

export default defineSchedule({
	name: "notifications.release",
	description: "Sends what quiet hours held back and the digests that are due",
	cron: "*/5 * * * *",
	async run({ logger }) {
		const released = await release();
		if (released) logger.info({ released }, "held notifications released");
	},
});
