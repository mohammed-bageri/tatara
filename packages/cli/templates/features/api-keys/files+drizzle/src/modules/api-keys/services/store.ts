import type { ApiKeyRow, ApiKeyStore } from "@tatara/auth";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "#core/db/client";
import { apiKeys } from "#modules/api-keys/db/api-keys.schema";

const toRow = (record: typeof apiKeys.$inferSelect): ApiKeyRow => ({
	...record,
	scopes: JSON.parse(record.scopes) as string[],
});

/** API keys in the api_keys table; scopes are stored as JSON text. */
export const apiKeyStore: ApiKeyStore = {
	async insert(row) {
		await db.insert(apiKeys).values({ ...row, scopes: JSON.stringify(row.scopes) });
	},
	async find(id) {
		const [record] = await db.select().from(apiKeys).where(eq(apiKeys.id, id)).limit(1);
		return record ? toRow(record) : null;
	},
	async list(orgId) {
		const records = await db
			.select()
			.from(apiKeys)
			.where(eq(apiKeys.orgId, orgId))
			.orderBy(desc(apiKeys.createdAt));
		return records.map(toRow);
	},
	async revoke(orgId, id, at) {
		const live = and(eq(apiKeys.id, id), eq(apiKeys.orgId, orgId), isNull(apiKeys.revokedAt));
		const [found] = await db.select({ id: apiKeys.id }).from(apiKeys).where(live).limit(1);
		if (!found) return false;
		await db.update(apiKeys).set({ revokedAt: at }).where(live);
		return true;
	},
	async touch(id, at) {
		await db.update(apiKeys).set({ lastUsedAt: at }).where(eq(apiKeys.id, id));
	},
};
