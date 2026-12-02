/** @tatara/delete-guards: modules veto deleting another module's records; one 409 lists every reason. */
export {
	createDeleteGuards,
	DeleteBlockedError,
	type DeleteGuard,
	type DeleteGuardContext,
	type DeleteGuards,
	type DeleteRefusal,
	type DeleteRefusalReason,
	defineDeleteGuard,
} from "./guards.ts";
