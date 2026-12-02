import { x } from "tinyexec";
import { binEntry } from "./bin.ts";

/** The app's installed Biome as a JS entry run with this Node (see binEntry). */
export function biomeEntry(appRoot: string): string | undefined {
	return binEntry(appRoot, "@biomejs/biome", "biome");
}

/** Runs the Biome installed in `appRoot` with `args` in `cwd`; undefined when it isn't installed. */
export async function runBiome(appRoot: string, args: string[], cwd: string) {
	const entry = biomeEntry(appRoot);
	if (!entry) return undefined;
	return x(process.execPath, [entry, ...args], { throwOnError: false, nodeOptions: { cwd } });
}
