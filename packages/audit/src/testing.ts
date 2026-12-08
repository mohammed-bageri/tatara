/** An in-memory AuditStore with the same semantics as the ORM stores, for unit tests. */
import type { AuditFilter, AuditRecord, AuditStore } from "./types.ts";

function matches(row: AuditRecord, filter: AuditFilter): boolean {
	if (filter.actorId !== undefined && row.actorId !== filter.actorId) return false;
	if (filter.actorKind !== undefined && row.actorKind !== filter.actorKind) return false;
	if (filter.targetKind !== undefined && row.targetKind !== filter.targetKind) return false;
	if (filter.targetId !== undefined && row.targetId !== filter.targetId) return false;
	if (filter.from && row.at < filter.from) return false;
	if (filter.to && row.at >= filter.to) return false;
	const actions = filter.actions ?? [];
	if (actions.length === 0) return true;
	return actions.some((a) =>
		a.endsWith("*") ? row.action.startsWith(a.slice(0, -1)) : row.action === a,
	);
}

/** Newest first, then by id descending: the order every store returns. */
function newestFirst(a: AuditRecord, b: AuditRecord): number {
	return b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

export function memoryAuditStore(): AuditStore & { rows: AuditRecord[] } {
	const rows: AuditRecord[] = [];
	return {
		rows,
		async insert(record) {
			if (
				record.dedupeKey !== null &&
				rows.some((r) => r.orgId === record.orgId && r.dedupeKey === record.dedupeKey)
			)
				return;
			rows.push(structuredClone(record));
		},
		async list(orgId, filter, limit, after) {
			return rows
				.filter((r) => r.orgId === orgId && matches(r, filter))
				.filter(
					(r) =>
						!after || r.at < after.at || (r.at.getTime() === after.at.getTime() && r.id < after.id),
				)
				.sort(newestFirst)
				.slice(0, limit)
				.map((r) => structuredClone(r));
		},
		async purge(before, limit) {
			const doomed = rows.filter((r) => r.at < before).slice(0, limit);
			for (const row of doomed) rows.splice(rows.indexOf(row), 1);
			return doomed.length;
		},
	};
}
