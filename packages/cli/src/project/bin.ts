import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The JS entry of `bin` from the app's installed `pkg`, to run with this Node:
 * node_modules/.bin/<bin> is a `.cmd` shim on Windows, which can't be spawned directly.
 */
export function binEntry(appRoot: string, pkg: string, bin: string = pkg): string | undefined {
	const dir = join(appRoot, "node_modules", pkg);
	const pkgFile = join(dir, "package.json");
	if (!existsSync(pkgFile)) return undefined;
	const field = (
		JSON.parse(readFileSync(pkgFile, "utf8")) as { bin?: string | Record<string, string> }
	).bin;
	const rel = typeof field === "string" ? field : field?.[bin];
	if (!rel) return undefined;
	const entry = join(dir, rel);
	return existsSync(entry) ? entry : undefined;
}
