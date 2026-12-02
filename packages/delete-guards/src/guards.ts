import { ConflictError } from "@tatara/http";

/** Why a delete is refused: a stable code (`<module>.<reason>`), or the code with a message. */
export type DeleteRefusalReason = string | { code: string; message?: string };

/** What every guard gets; apps extend it with their executor (see `createDeleteGuards`). */
export interface DeleteGuardContext {
	/** the caller's transaction, so a guard reads what the delete would see */
	executor?: unknown;
	orgId?: string | null;
}

export interface DeleteGuard<Ctx = DeleteGuardContext> {
	/** what it guards, e.g. `employee` */
	resource: string;
	/** unique across guards, e.g. `performance.employee_history` */
	name: string;
	/** a reason to refuse deleting `id`, or null to allow it */
	check: (
		id: string,
		ctx: Ctx,
	) =>
		| Promise<DeleteRefusalReason | readonly DeleteRefusalReason[] | null | undefined>
		| DeleteRefusalReason
		| readonly DeleteRefusalReason[]
		| null
		| undefined;
}

export interface DeleteRefusal {
	resource: string;
	id: string;
	guard: string;
	code: string;
	message: string | null;
}

/** 409 DELETE_BLOCKED; `details.refusals` lists every guard's reason. */
export class DeleteBlockedError extends ConflictError {
	readonly refusals: DeleteRefusal[];
	constructor(resource: string, refusals: DeleteRefusal[]) {
		super(`This ${resource} can't be deleted while other records depend on it`, {
			code: "DELETE_BLOCKED",
			details: { resource, refusals },
		});
		this.refusals = refusals;
	}
}

/**
 * A module's veto on deleting another module's resource, without that module importing it.
 * Export it as `guard` from `<module>/delete-guards/<name>.ts`; `tatara sync` lists every one.
 */
export function defineDeleteGuard<Ctx = DeleteGuardContext>(
	resource: string,
	check: DeleteGuard<Ctx>["check"],
	options: { name?: string } = {},
): DeleteGuard<Ctx> {
	if (!resource) throw new Error("defineDeleteGuard: resource is required");
	return { resource, name: options.name ?? resource, check };
}

function index<Ctx>(guards: readonly DeleteGuard<Ctx>[]): Map<string, DeleteGuard<Ctx>[]> {
	const names = new Set<string>();
	const byResource = new Map<string, DeleteGuard<Ctx>[]>();
	for (const g of guards) {
		if (!g || typeof g.check !== "function" || !g.resource || !g.name)
			throw new Error(`Delete guard "${g?.name ?? "?"}" needs a resource, a name and check()`);
		if (names.has(g.name)) throw new Error(`Duplicate delete guard "${g.name}"`);
		names.add(g.name);
		byResource.set(g.resource, [...(byResource.get(g.resource) ?? []), g]);
	}
	return byResource;
}

type Source<Ctx> = readonly DeleteGuard<Ctx>[] | (() => Promise<readonly DeleteGuard<Ctx>[]>);

/**
 * The app's guards. Pass a loader (`() => import("#generated/deleteGuards")…`) when guard files
 * import this module, so neither loads the other first.
 */
export function createDeleteGuards<Ctx = DeleteGuardContext>(source: Source<Ctx>) {
	let loaded: Promise<Map<string, DeleteGuard<Ctx>[]>> | undefined;
	let override: Map<string, DeleteGuard<Ctx>[]> | null = null;
	const registry = () => {
		if (override) return Promise.resolve(override);
		loaded ??= Promise.resolve(typeof source === "function" ? source() : source).then(index);
		return loaded;
	};

	/**
	 * Every guard's reasons not to delete these ids, empty when the delete may go ahead. Guards run
	 * one after another: they usually share the caller's transaction.
	 */
	async function deleteRefusals(
		resource: string,
		ids: string | readonly string[],
		ctx: Ctx,
	): Promise<DeleteRefusal[]> {
		const guards = (await registry()).get(resource) ?? [];
		const out: DeleteRefusal[] = [];
		for (const id of typeof ids === "string" ? [ids] : ids) {
			for (const guard of guards) {
				const result = await guard.check(id, ctx);
				if (result === null || result === undefined) continue;
				const reasons = (Array.isArray(result) ? result : [result]) as DeleteRefusalReason[];
				for (const reason of reasons) {
					const { code, message } = typeof reason === "string" ? { code: reason } : reason;
					out.push({ resource, id, guard: guard.name, code, message: message ?? null });
				}
			}
		}
		return out;
	}

	/** 409 DELETE_BLOCKED with every reason when any guard refuses. Call it inside the delete's transaction. */
	async function assertDeletable(
		resource: string,
		ids: string | readonly string[],
		ctx: Ctx,
	): Promise<void> {
		const refusals = await deleteRefusals(resource, ids, ctx);
		if (refusals.length > 0) throw new DeleteBlockedError(resource, refusals);
	}

	/** The resources that have guards. */
	async function guardedResources(): Promise<string[]> {
		return [...(await registry()).keys()].sort();
	}

	/** Test-only: replace the discovered guards (null restores them). */
	function setDeleteGuardsForTesting(guards: readonly DeleteGuard<Ctx>[] | null): void {
		override = guards ? index(guards) : null;
	}

	return { assertDeletable, deleteRefusals, guardedResources, setDeleteGuardsForTesting };
}

export type DeleteGuards<Ctx = DeleteGuardContext> = ReturnType<typeof createDeleteGuards<Ctx>>;
