import { defineDeleteGuard } from "#core/delete-guards/index";

/**
 * Refuses deleting a __nameKebab__ that __moduleKebab__ still needs. Read through `ctx.executor` (the delete's
 * transaction) and return a code such as "__moduleSnake__.in_use", `{ code, message }`, or null to allow it.
 */
export const guard = defineDeleteGuard("__nameKebab__", (_id, _ctx) => null, {
	name: "__moduleKebab__.__nameKebab__",
});
