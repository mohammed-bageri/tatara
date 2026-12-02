import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { x } from "tinyexec";

/**
 * The app's installed Biome as a JS entry run with this Node: node_modules/.bin/biome is a
 * `biome.cmd` shim on Windows, which can't be spawned directly.
 */
export function biomeEntry(appRoot: string): string | undefined {
	const dir = join(appRoot, "node_modules", "@biomejs", "biome");
	const pkgFile = join(dir, "package.json");
	if (!existsSync(pkgFile)) return undefined;
	const { bin } = JSON.parse(readFileSync(pkgFile, "utf8")) as {
		bin?: string | Record<string, string>;
	};
	const rel = typeof bin === "string" ? bin : bin?.biome;
	if (!rel) return undefined;
	const entry = join(dir, rel);
	return existsSync(entry) ? entry : undefined;
}

/** Runs the Biome installed in `appRoot` with `args` in `cwd`; undefined when it isn't installed. */
export async function runBiome(appRoot: string, args: string[], cwd: string) {
	const entry = biomeEntry(appRoot);
	if (!entry) return undefined;
	return x(process.execPath, [entry, ...args], { throwOnError: false, nodeOptions: { cwd } });
}
