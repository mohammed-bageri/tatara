import { shutdown } from "@tatara/core";
import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { defineSchedule, startCron } from "./index.ts";

const logger = pino({ level: "silent" });

// Its own file: shutdown() runs once per process.
describe("cron on shutdown", () => {
	it("waits for a run in flight before shutdown moves on", async () => {
		let started = false;
		let finished = false;
		const schedule = defineSchedule({
			name: "slow",
			cron: "* * * * * *",
			async run() {
				started = true;
				await new Promise((r) => setTimeout(r, 300));
				finished = true;
			},
		});
		const lock = { add: async () => true };
		startCron({ schedules: [schedule], lock, logger });
		await vi.waitFor(() => expect(started).toBe(true), { timeout: 2_500 });
		const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		await shutdown(0);
		expect(finished).toBe(true);
		expect(exit).toHaveBeenCalledWith(0);
		exit.mockRestore();
	});
});
