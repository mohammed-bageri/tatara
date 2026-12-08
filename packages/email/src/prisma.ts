/** The queue and suppression stores for Prisma (models in prisma/models/email.prisma). */
import { randomUUID } from "node:crypto";
import type {
	EmailJob,
	EmailJobFilter,
	EmailJobStatus,
	EmailLogEntry,
	EmailQueueStore,
	SentMessageRef,
} from "./queue.ts";
import type { SuppressionReason, SuppressionStore } from "./suppression.ts";

interface Delegate<Row> {
	findFirst(args: unknown): Promise<Row | null>;
	findMany(args: unknown): Promise<Row[]>;
	createMany(args: unknown): Promise<{ count: number }>;
	updateMany(args: unknown): Promise<{ count: number }>;
	deleteMany(args: unknown): Promise<{ count: number }>;
}

/** The delegates the stores use, as Prisma generates them from the app's models. */
export interface PrismaEmailClient {
	emailJob: Delegate<EmailJob>;
	emailSendLog: Pick<Delegate<EmailLogEntry & { id: string }>, "findFirst" | "createMany">;
}

export interface PrismaSuppressionClient {
	emailSuppression: Pick<
		Delegate<{ hash: string; reason: SuppressionReason }>,
		"findMany" | "createMany" | "updateMany"
	>;
}

const matching = (filter: EmailJobFilter, from: readonly EmailJobStatus[]) => ({
	status: { in: [...from] },
	...("ids" in filter
		? { id: { in: [...filter.ids] } }
		: "idempotencyKey" in filter
			? { idempotencyKey: filter.idempotencyKey }
			: { entityType: filter.entityType, entityId: filter.entityId }),
});

const toJob = (row: EmailJob): EmailJob => ({
	...row,
	variables: (row.variables ?? {}) as Record<string, unknown>,
});

/**
 * The EmailQueueStore for Prisma. `executor` is the app's client or an interactive transaction.
 * Jobs are claimed one conditional update at a time, so it needs no raw SQL on either database.
 */
export function prismaEmailQueueStore(client: unknown): EmailQueueStore {
	const db = client as PrismaEmailClient;
	const on = (executor: unknown) => (executor ?? db) as PrismaEmailClient;
	const one = async (where: unknown) => {
		const row = await db.emailJob.findFirst({ where });
		return row ? toJob(row) : null;
	};
	return {
		async insert(job, executor) {
			const id = randomUUID();
			// skipDuplicates: a unique violation would abort the caller's Postgres transaction
			const { count } = await on(executor).emailJob.createMany({
				data: [{ ...job, id }],
				skipDuplicates: true,
			});
			return count === 1 ? id : null;
		},
		async claimDue(now, limit, leaseUntil) {
			const due = await db.emailJob.findMany({
				where: {
					OR: [
						{ status: "pending", scheduledFor: { lte: now }, nextAttemptAt: { lte: now } },
						{ status: "processing", claimedUntil: { lt: now } },
					],
				},
				orderBy: { nextAttemptAt: "asc" },
				take: limit,
				select: {
					id: true,
					status: true,
					updatedAt: true,
					claimedUntil: true,
					nextAttemptAt: true,
				},
			});
			const claimed: string[] = [];
			for (const job of due) {
				const expired = job.status === "processing";
				// unchanged since read: another worker claiming it first changes status or updatedAt
				const { count } = await db.emailJob.updateMany({
					where: {
						id: job.id,
						status: job.status,
						updatedAt: job.updatedAt,
						claimedUntil: job.claimedUntil,
						nextAttemptAt: job.nextAttemptAt,
					},
					data: {
						status: "processing",
						claimedUntil: leaseUntil,
						updatedAt: now,
						// its worker died: the attempt it crashed in counts
						...(expired ? { attempts: { increment: 1 } } : {}),
					},
				});
				if (count === 1) claimed.push(job.id);
			}
			if (claimed.length === 0) return [];
			const rows = await db.emailJob.findMany({
				where: { id: { in: claimed } },
				orderBy: { nextAttemptAt: "asc" },
			});
			return rows.map(toJob);
		},
		async update(id, patch, lease) {
			const where = lease ? { id, status: "processing", claimedUntil: lease } : { id };
			return (await db.emailJob.updateMany({ where, data: patch })).count === 1;
		},
		async updateWhere(filter, from, patch, executor) {
			return (
				await on(executor).emailJob.updateMany({ where: matching(filter, from), data: patch })
			).count;
		},
		async deleteWhere(filter, from, executor) {
			return (await on(executor).emailJob.deleteMany({ where: matching(filter, from) })).count;
		},
		get: (id) => one({ id }),
		findByIdempotencyKey: (key) => one({ idempotencyKey: key }),
		async log(entry) {
			await db.emailSendLog.createMany({ data: [{ ...entry, id: randomUUID() }] });
		},
		async findSent(providerMessageId) {
			const row = await db.emailSendLog.findFirst({
				where: { providerMessageId, status: "sent" },
				select: { orgId: true, jobId: true, recipient: true },
			});
			return (row as SentMessageRef | null) ?? null;
		},
	};
}

/** The SuppressionStore for Prisma. */
export function prismaSuppressionStore(client: unknown): SuppressionStore {
	const db = client as PrismaSuppressionClient;
	return {
		async find(orgId, hashes) {
			if (hashes.length === 0) return new Map();
			const rows = await db.emailSuppression.findMany({
				where: { orgId, hash: { in: [...hashes] } },
				select: { hash: true, reason: true },
			});
			return new Map(rows.map((r) => [r.hash, r.reason]));
		},
		async add(entry) {
			const at = new Date();
			const { count } = await db.emailSuppression.createMany({
				data: [{ ...entry, createdAt: at, updatedAt: at }],
				skipDuplicates: true,
			});
			if (count === 1 || entry.reason === "unsubscribed") return;
			// a bounce or complaint replaces an unsubscribe, in one conditional update
			await db.emailSuppression.updateMany({
				where: { orgId: entry.orgId, hash: entry.hash, reason: "unsubscribed" },
				data: { reason: entry.reason, sourceJobId: entry.sourceJobId, updatedAt: at },
			});
		},
	};
}
