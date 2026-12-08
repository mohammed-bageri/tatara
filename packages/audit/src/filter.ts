import type { AuditFilter } from "./types.ts";

/** `projects.*` → LIKE `projects.%`, with `\`, `%` and `_` escaped (backslash escapes in Postgres and MySQL). */
export function prefixPattern(action: string): string {
	return `${action.slice(0, -1).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

export function splitActions(filter: AuditFilter): { exact: string[]; prefixes: string[] } {
	const actions = filter.actions ?? [];
	return {
		exact: actions.filter((a) => !a.endsWith("*")),
		prefixes: actions.filter((a) => a.endsWith("*")),
	};
}
