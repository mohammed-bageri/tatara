/** A label and description in another language, by locale (e.g. `{ ar: { label: "…" } }`). */
export type AuditActionLabels = Record<string, { label: string; description?: string }>;

export interface AuditActionSpec {
	readonly label?: string;
	readonly description?: string;
	readonly labels?: AuditActionLabels;
	/** the kind of target entries with this action name, e.g. `project` */
	readonly target?: string;
}

/** One module's actions, the default export of its `audit/index.ts`. Names are `<module>.<past tense>`. */
export type AuditActions = Record<string, AuditActionSpec>;

/** The action names of one slice (or a union of slices), for a typed `audit()`. */
export type AuditActionsOf<S> = S extends AuditActions ? keyof S & string : never;

const NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/** Declares a module's audit actions; names stay literal so the app's action type is exact. */
export function defineAuditActions<const A extends AuditActions>(actions: A): A {
	for (const name of Object.keys(actions)) {
		if (!NAME.test(name))
			throw new Error(`Audit action "${name}" must look like <module>.<action> (lowercase)`);
	}
	return actions;
}

/** Merges every module's actions; a name may be declared once. */
export function mergeAuditActions(...slices: readonly AuditActions[]): AuditActions {
	const out: Record<string, AuditActionSpec> = {};
	for (const slice of slices) {
		for (const [name, spec] of Object.entries(slice)) {
			if (Object.hasOwn(out, name)) throw new Error(`Audit action "${name}" is declared twice`);
			out[name] = spec;
		}
	}
	return out;
}
