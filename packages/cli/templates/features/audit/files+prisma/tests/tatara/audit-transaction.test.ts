import { beforeEach, describe, expect, it } from "vitest";
import { audit, auditLog } from "#core/audit/index";
import { db } from "#core/db/client";
import { resetDatabase } from "#tests/helpers/db";

const entry = { orgId: "org-a", actor: null, action: "example.greeting_sent" } as const;

describe("audit in a transaction", () => {
	beforeEach(async () => {
		await resetDatabase();
	});

	it("commits and rolls back with the caller's transaction", async () => {
		await db.$transaction(async (tx) => {
			await audit(tx, { ...entry, target: { kind: "greeting", id: "kept" } });
		});
		await db
			.$transaction(async (tx) => {
				await audit(tx, { ...entry, target: { kind: "greeting", id: "rolled-back" } });
				throw new Error("roll back");
			})
			.catch(() => undefined);
		expect((await auditLog.list("org-a")).items.map((r) => r.targetId)).toEqual(["kept"]);
	});
});
