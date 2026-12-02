import { splitActions } from "./filter.ts";
import type { AuditCursor, AuditFilter, AuditRecord, AuditStore } from "./types.ts";

interface AuditModel {
	createMany(args: object): Promise<{ count: number }>;
	findMany(args: object): Promise<AuditRecord[]>;
	deleteMany(args: object): Promise<{ count: number }>;
}

/** What the store needs from the app's PrismaClient (or a transaction): prisma/models/audit.prisma. */
interface PrismaAuditClient {
	auditLog: AuditModel;
}

function where(orgId: string, filter: AuditFilter, after?: AuditCursor): object {
	const { exact, prefixes } = splitActions(filter);
	const and: object[] = [];
	if (exact.length + prefixes.length > 0)
		and.push({
			OR: [
				...(exact.length ? [{ action: { in: exact } }] : []),
				...prefixes.map((p) => ({ action: { startsWith: p.slice(0, -1) } })),
			],
		});
	if (after) and.push({ OR: [{ at: { lt: after.at } }, { at: after.at, id: { lt: after.id } }] });
	const at = {
		...(filter.from ? { gte: filter.from } : {}),
		...(filter.to ? { lt: filter.to } : {}),
	};
	return {
		orgId,
		...(filter.actorId !== undefined && { actorId: filter.actorId }),
		...(filter.actorKind !== undefined && { actorKind: filter.actorKind }),
		...(filter.targetKind !== undefined && { targetKind: filter.targetKind }),
		...(filter.targetId !== undefined && { targetId: filter.targetId }),
		...(Object.keys(at).length > 0 && { at }),
		...(and.length > 0 && { AND: and }),
	};
}

/** The AuditStore for Prisma; `insert` writes through the caller's transaction client when given one. */
export function prismaAuditStore(client: { auditLog: unknown }): AuditStore {
	const db = client as unknown as PrismaAuditClient;

	return {
		async insert(record, executor) {
			const target = (executor as PrismaAuditClient | undefined) ?? db;
			// a null Json field must be left out: Prisma wants Prisma.DbNull, not null
			const { summary, ...rest } = record;
			await target.auditLog.createMany({
				data: [summary === null ? rest : record],
				// ON CONFLICT DO NOTHING / INSERT IGNORE, only when there is a key to repeat
				skipDuplicates: record.dedupeKey !== null,
			});
		},

		async list(orgId, filter, limit, after) {
			return db.auditLog.findMany({
				where: where(orgId, filter, after),
				orderBy: [{ at: "desc" }, { id: "desc" }],
				take: limit,
			});
		},

		async purge(before, limit) {
			const rows = (await db.auditLog.findMany({
				where: { at: { lt: before } },
				select: { id: true },
				take: limit,
			})) as { id: string }[];
			if (rows.length === 0) return 0;
			return (await db.auditLog.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })).count;
		},
	};
}
