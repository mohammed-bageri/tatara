import type { Codemod } from "../codemods.ts";

const UPDATE = /\[\s*(["'])member\1\s*,\s*\1update\1\s*\]/g;

/** Start and end of the innermost `[...]` around `at`, skipping the tuple at `at` itself. */
function enclosingArray(text: string, at: number): [number, number] | null {
	let depth = 0;
	let start = -1;
	for (let i = at - 1; i >= 0; i--) {
		const ch = text[i];
		if (ch === "]") depth++;
		else if (ch === "[") {
			if (depth === 0) {
				start = i;
				break;
			}
			depth--;
		}
	}
	if (start < 0) return null;
	depth = 0;
	for (let i = start; i < text.length; i++) {
		const ch = text[i];
		if (ch === "[") depth++;
		else if (ch === "]" && --depth === 0) return [start, i + 1];
	}
	return null;
}

/** Adds member:assign-roles and member:grant next to every member:update a role grants. */
export function addMemberGrants(text: string): string {
	let out = "";
	let last = 0;
	for (const match of text.matchAll(UPDATE)) {
		const at = match.index as number;
		const array = enclosingArray(text, at);
		if (!array) continue;
		const grants = text.slice(...array);
		const q = match[1] as string;
		const missing = ["assign-roles", "grant"].filter(
			(action) => !new RegExp(`(["'])member\\1\\s*,\\s*\\1${action}\\1`).test(grants),
		);
		if (missing.length === 0) continue;
		const end = at + match[0].length;
		const lineStart = text.lastIndexOf("\n", at) + 1;
		const indent = /^[ \t]*/.exec(text.slice(lineStart, at))?.[0] ?? "";
		const ownLine = text.slice(lineStart, at).trim() === "";
		const sep = ownLine ? `,\n${indent}` : ", ";
		out += `${text.slice(last, end)}${missing.map((a) => `${sep}[${q}member${q}, ${q}${a}${q}]`).join("")}`;
		last = end;
	}
	return out + text.slice(last);
}

/**
 * @tatara/authz splits member:update: assigning roles needs member:assign-roles and granting or
 * denying overlays member:grant. Roles that granted member:update keep what they could do.
 */
export const authzMemberGrants: Codemod = {
	version: "0.25.0",
	id: "authz-member-grants",
	description: "Roles that grant member:update also grant member:assign-roles and member:grant",
	async run(ctx) {
		if (!(ctx.project.config.addons as string[]).includes("authz")) return;
		const changed: string[] = [];
		for (const path of await ctx.list(["src/**/*.ts"])) {
			const text = await ctx.read(path);
			if (!text.includes("roleGrants")) continue;
			const next = addMemberGrants(text);
			if (next !== text) {
				await ctx.write(path, next);
				changed.push(path);
			}
		}
		if (changed.length > 0)
			ctx.report.notes.push(
				`Assigning roles needs member:assign-roles and granting overlays member:grant now (both were member:update). Roles that granted member:update got both in ${changed.join(", ")}; drop them where a role should not hand out access.`,
			);
	},
};
