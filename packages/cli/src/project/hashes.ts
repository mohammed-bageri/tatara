import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { glob } from "tinyglobby";

/**
 * What `tatara new` leaves on disk that is not generated source: installs, secrets, build output,
 * lockfiles, sync output and migrations. Every other file in a fresh app is tatara's.
 */
export const UNTRACKED_PATTERNS = [
	"node_modules/**",
	".git/**",
	"tatara.json",
	".env",
	".env.local",
	"pnpm-lock.yaml",
	"package-lock.json",
	"bun.lock",
	"bun.lockb",
	"dist/**",
	"coverage/**",
	"src/generated/**",
	"drizzle/**",
	"prisma/migrations/**",
	"**/*.log",
] as const;

/** Hash of `text` with line endings normalised, so a CRLF checkout matches what was generated. */
export function hashContent(text: string): string {
	return `sha256-${createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("base64")}`;
}

/** Relative POSIX path → content hash for each of `paths` that exists under `root`. */
export async function hashFiles(
	root: string,
	paths: Iterable<string>,
): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const path of [...new Set(paths)].map((p) => p.replaceAll("\\", "/")).sort()) {
		const full = join(root, path);
		if (existsSync(full)) out[path] = hashContent(await readFile(full, "utf8"));
	}
	return out;
}

/**
 * Hashes every file of a freshly generated app (`tatara new`, or a rendered release). Only valid
 * right after generation: later, files the app created would be recorded as tatara's.
 */
export async function hashGeneratedFiles(root: string): Promise<Record<string, string>> {
	const paths = await glob(["**"], {
		cwd: root,
		dot: true,
		onlyFiles: true,
		ignore: [...UNTRACKED_PATTERNS],
	});
	return hashFiles(root, paths);
}
