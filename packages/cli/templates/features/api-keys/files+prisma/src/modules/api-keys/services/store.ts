import type { ApiKeyRow, ApiKeyStore } from "@tatara/auth";
import { db } from "#core/db/client";

type ApiKeyRecord = Omit<ApiKeyRow, "scopes"> & { scopes: string };

const toRow = (record: ApiKeyRecord): ApiKeyRow => ({
	...record,
	scopes: JSON.parse(record.scopes) as string[],
});

/** API keys in the api_keys table (prisma/models/api-keys.prisma); scopes are stored as JSON text. */
export const apiKeyStore: ApiKeyStore = {
	async insert(row) {
		await db.apiKey.create({ data: { ...row, scopes: JSON.stringify(row.scopes) } });
	},
	async find(id) {
		const record = await db.apiKey.findUnique({ where: { id } });
		return record ? toRow(record) : null;
	},
	async list(orgId) {
		const records = await db.apiKey.findMany({ where: { orgId }, orderBy: { createdAt: "desc" } });
		return records.map(toRow);
	},
	async revoke(orgId, id, at) {
		const { count } = await db.apiKey.updateMany({
			where: { id, orgId, revokedAt: null },
			data: { revokedAt: at },
		});
		return count > 0;
	},
	async touch(id, at) {
		await db.apiKey.updateMany({ where: { id }, data: { lastUsedAt: at } });
	},
};
