import { defineSchedule } from "@tatara/jobs";
import { emailQueue } from "#core/email/queue";

export default defineSchedule({
	name: "email.process",
	description: "Sends queued emails that are due: retries, scheduled and held-then-released ones",
	cron: "*/30 * * * * *",
	async run({ logger }) {
		const { processed, failed } = await emailQueue.process();
		if (processed || failed) logger.info({ processed, failed }, "email queue run");
	},
});
