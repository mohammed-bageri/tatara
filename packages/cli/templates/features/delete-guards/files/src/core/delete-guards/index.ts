import { createDeleteGuards, type DeleteGuard, defineDeleteGuard as define } from "@tatara/delete-guards";
import type { Executor } from "#core/db/client";

/** What every guard gets from the deleting service: its executor (the delete's transaction) and org. */
export interface DeleteContext {
	executor: Executor;
	orgId?: string | null;
}

export type AppDeleteGuard = DeleteGuard<DeleteContext>;

/** A veto on deleting `resource`; export it as `guard` from `<module>/delete-guards/<name>.ts`. */
export function defineDeleteGuard(
	resource: string,
	check: AppDeleteGuard["check"],
	options?: { name?: string },
): AppDeleteGuard {
	return define<DeleteContext>(resource, check, options);
}

// loaded on first use: guard files import this module, and `tatara sync` lists them
export const { assertDeletable, deleteRefusals, guardedResources, setDeleteGuardsForTesting } =
	createDeleteGuards<DeleteContext>(async () => (await import("#generated/deleteGuards")).deleteGuards);
