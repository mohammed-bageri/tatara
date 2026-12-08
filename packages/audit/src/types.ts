/** Who did it: a signed-in user, a service credential, or the app itself (jobs, hooks, commands). */
export type AuditActorKind = "user" | "service" | "system";

export interface AuditActor {
	kind: AuditActorKind;
	/** the user or service id; null for the system */
	id: string | null;
}

export interface AuditTarget {
	/** what was acted on, e.g. `project` */
	kind: string;
	id: string;
}

/** A sentence for people: one string, or one per locale (`{ en: "…", ar: "…" }`). */
export type AuditSummary = string | Record<string, string>;

/** One stored entry. Entries are appended and never changed; only retention removes them. */
export interface AuditRecord {
	id: string;
	orgId: string;
	actorKind: AuditActorKind;
	actorId: string | null;
	action: string;
	targetKind: string | null;
	targetId: string | null;
	summary: AuditSummary | null;
	meta: Record<string, unknown>;
	/** a second entry with the org's same key is dropped, e.g. a retried event subscriber */
	dedupeKey: string | null;
	at: Date;
}

/** Narrows an org's entries; every field is optional and they combine with AND. */
export interface AuditFilter {
	actorId?: string;
	actorKind?: AuditActorKind;
	/** exact names, or a prefix ending in `*` (`projects.*`) */
	actions?: readonly string[];
	targetKind?: string;
	targetId?: string;
	/** inclusive */
	from?: Date;
	/** exclusive */
	to?: Date;
}

/** Where a page ended; the next page starts after it (newest first). */
export interface AuditCursor {
	at: Date;
	id: string;
}

/** Everything audit reads and writes; implemented for each ORM. */
export interface AuditStore {
	/** appends `record` through `executor` (the caller's transaction) or the store's own database */
	insert(record: AuditRecord, executor?: unknown): Promise<void>;
	/** the org's entries matching `filter`, newest first, starting after `after` */
	list(
		orgId: string,
		filter: AuditFilter,
		limit: number,
		after?: AuditCursor,
	): Promise<AuditRecord[]>;
	/** removes at most `limit` entries older than `before` (every org); returns how many */
	purge(before: Date, limit: number): Promise<number>;
}
