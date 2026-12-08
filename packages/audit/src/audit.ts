import { z } from "@hono/zod-openapi";
import { OrgRequiredError, type Principal } from "@tatara/auth";
import { newId } from "@tatara/db";
import { decodeCursor, encodeCursor, UnauthorizedError } from "@tatara/http";
import type { AuditActions } from "./catalog.ts";
import type {
	AuditActor,
	AuditFilter,
	AuditRecord,
	AuditStore,
	AuditSummary,
	AuditTarget,
} from "./types.ts";

/** The app itself: jobs, hooks, commands and anything without a caller. */
export const SYSTEM_ACTOR: AuditActor = Object.freeze({ kind: "system", id: null });

/** The actor for a request's principal; null (no caller) is the system. */
export function actorOf(principal: Principal | null | undefined): AuditActor {
	if (!principal) return SYSTEM_ACTOR;
	return { kind: principal.kind === "service" ? "service" : "user", id: principal.userId };
}

export interface AuditEntry<A extends string = string> {
	orgId: string;
	/** an actor, the request's principal, or null for the system */
	actor: AuditActor | Principal | null;
	action: A;
	target?: AuditTarget | null;
	summary?: AuditSummary | null;
	/** extra JSON, e.g. the changed fields; never secrets */
	meta?: Record<string, unknown>;
	/** a second entry with the org's same key is dropped (e.g. the domain event's id) */
	dedupeKey?: string | null;
}

export interface AuditQuery extends AuditFilter {
	/** `nextCursor` of the previous page */
	cursor?: string;
	/** 1–500, default 50 */
	limit?: number;
}

export interface AuditPage {
	items: AuditRecord[];
	nextCursor: string | null;
}

export interface AuditOptions {
	store: AuditStore;
	/** every module's actions (`mergeAuditActions`); an action outside it throws */
	catalog?: AuditActions;
	/** apps without organizations: the org requests act in */
	singleTenant?: string;
	/** `purge()` removes entries older than this many days; null keeps them (default 365) */
	retentionDays?: number | null;
	now?: () => Date;
}

const positionSchema = z.object({ at: z.iso.datetime(), id: z.string().min(1) });
const DAY = 86_400_000;

function isPrincipal(actor: AuditActor | Principal): actor is Principal {
	return "userId" in actor;
}

export function createAudit<A extends string = string>(options: AuditOptions) {
	const { store, catalog } = options;
	const now = options.now ?? (() => new Date());
	const retentionDays = options.retentionDays === undefined ? 365 : options.retentionDays;

	function toRecord(entry: AuditEntry<A>): AuditRecord {
		if (!entry.orgId) throw new Error(`audit "${entry.action}": orgId is required`);
		if (catalog && !Object.hasOwn(catalog, entry.action))
			throw new Error(`Audit action "${entry.action}" is not in the catalog`);
		const actor = entry.actor
			? isPrincipal(entry.actor)
				? actorOf(entry.actor)
				: entry.actor
			: SYSTEM_ACTOR;
		return {
			id: newId(),
			orgId: entry.orgId,
			actorKind: actor.kind,
			actorId: actor.id,
			action: entry.action,
			targetKind: entry.target?.kind ?? null,
			targetId: entry.target?.id ?? null,
			summary: entry.summary ?? null,
			meta: entry.meta ?? {},
			dedupeKey: entry.dedupeKey ?? null,
			at: now(),
		};
	}

	/**
	 * Appends one entry. Pass the caller's transaction first so the entry commits (or rolls back)
	 * with the change it records; without one it is written on its own.
	 */
	async function audit(entry: AuditEntry<A>): Promise<void>;
	async function audit(executor: unknown, entry: AuditEntry<A>): Promise<void>;
	async function audit(first: unknown, second?: AuditEntry<A>): Promise<void> {
		const [executor, entry] =
			second === undefined ? [undefined, first as AuditEntry<A>] : [first, second];
		await store.insert(toRecord(entry), executor ?? undefined);
	}

	/** The org's entries, newest first. 400 INVALID_CURSOR for a cursor that doesn't parse. */
	async function list(orgId: string, query: AuditQuery = {}): Promise<AuditPage> {
		const { cursor, limit: asked, ...filter } = query;
		const limit = Math.min(Math.max(Math.trunc(asked ?? 50), 1), 500);
		const position = cursor ? decodeCursor(positionSchema, cursor) : undefined;
		const after = position ? { at: new Date(position.at), id: position.id } : undefined;
		const rows = await store.list(orgId, filter, limit + 1, after);
		const items = rows.slice(0, limit);
		const last = items.at(-1);
		return {
			items,
			nextCursor:
				rows.length > limit && last
					? encodeCursor({ at: last.at.toISOString(), id: last.id })
					: null,
		};
	}

	/**
	 * Removes entries older than `before` (default: the retention period) in batches; returns how
	 * many. Without a retention period and without `before` it removes nothing.
	 */
	async function purge(input: { before?: Date; batchSize?: number } = {}): Promise<number> {
		const before =
			input.before ??
			(retentionDays === null ? null : new Date(now().getTime() - retentionDays * DAY));
		if (!before) return 0;
		const batch = input.batchSize ?? 1000;
		let removed = 0;
		for (;;) {
			const n = await store.purge(before, batch);
			removed += n;
			if (n < batch) return removed;
		}
	}

	/** The org a request acts in: 401 without a principal, 400 ORG_REQUIRED without an org. */
	function orgOf(c: { get(key: "principal"): Principal | null }): string {
		const principal = c.get("principal");
		if (!principal) throw new UnauthorizedError();
		const orgId = principal.orgId ?? options.singleTenant;
		if (!orgId) throw new OrgRequiredError();
		return orgId;
	}

	return {
		audit,
		list,
		purge,
		orgOf,
		catalog: catalog ?? {},
		retentionDays,
	};
}

export type Audit<A extends string = string> = ReturnType<typeof createAudit<A>>;
