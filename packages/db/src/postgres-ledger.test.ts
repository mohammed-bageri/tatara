import pg from "pg";
import { describe, expect, it, onTestFinished } from "vitest";
import { commandLedger } from "./postgres.ts";

const DATABASE_URL = process.env.TATARA_TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)("the Postgres command ledger", () => {
	it("gives up waiting for another deploy's lock after the timeout", async () => {
		const other = new pg.Client({ connectionString: DATABASE_URL });
		await other.connect();
		onTestFinished(() => other.end());
		await other.query("select pg_advisory_lock(hashtext('tatara:deploy'))");
		let ran = false;
		const started = Date.now();
		await expect(
			commandLedger(DATABASE_URL as string, { lockTimeoutMs: 200 }).exclusive(async () => {
				ran = true;
			}),
		).rejects.toThrow("another deploy is still running");
		expect(ran).toBe(false);
		expect(Date.now() - started).toBeLessThan(3_000);
		await other.query("select pg_advisory_unlock(hashtext('tatara:deploy'))");
		expect(await commandLedger(DATABASE_URL as string).exclusive(async () => "ran")).toBe("ran");
	});
});
