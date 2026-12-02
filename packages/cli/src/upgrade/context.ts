import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { glob } from "tinyglobby";
import { renderApp } from "../engine/generate.ts";
import type { Project } from "../project/config.ts";
import { ejectedPackages, pointAtEjected } from "../project/ejected.ts";
import { hashContent } from "../project/hashes.ts";
import type { Baseline } from "./baseline.ts";
import { importsOf } from "./codemods/imports.ts";
import { currentPath } from "./moves.ts";

export interface UpgradeReport {
	ran: string[];
	/** files a codemod wrote (relative paths) */
	written: string[];
	/** written files that were what tatara generated before the write; only these join the record */
	regenerated: string[];
	removed: string[];
	kept: { path: string; diff: string }[];
	notes: string[];
	/** codemods that changed nothing because the app needs a hand edit first; they run again next time */
	blocked: string[];
}

export interface UpgradeContext {
	project: Project;
	baseline: Baseline;
	report: UpgradeReport;
	read(path: string): Promise<string>;
	write(path: string, text: string): Promise<void>;
	/** Files matching `patterns` (tinyglobby, from the app root), including this upgrade's writes. */
	list(patterns: string[]): Promise<string[]>;
	/** Deletes a framework file the app never changed; a changed file is kept and reported. */
	removeIfUnchanged(path: string): Promise<"removed" | "kept" | "missing">;
	/** Deletes a file whose content was written elsewhere (a move). */
	remove(path: string): Promise<void>;
	/** Rewrites `from` and `from/...` import specifiers in src/ and tests/; returns files changed. */
	rewriteImports(from: string, to: string): Promise<number>;
	addDependency(name: string, range: string, opts?: { dev?: boolean }): Promise<void>;
	/** What this CLI version generates at `path` for the app's options (undefined if nothing). */
	renderCurrent(path: string): Promise<string | undefined>;
	/** Writes what this CLI generates at `path`; when it generates nothing there, removes the file if unchanged. */
	regenerate(path: string): Promise<"written" | "removed" | "kept" | "missing">;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const SOURCE = /\.(?:[cm]?ts|tsx)$/;
const SOURCE_GLOBS = ["src/**/*.{ts,tsx,mts,cts}", "tests/**/*.{ts,tsx,mts,cts}"];

/** The subset of glob syntax upgrade code uses: `**`, `*`, `{a,b}`. */
function globToRegExp(pattern: string): RegExp {
	let out = "";
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i] as string;
		if (c === "*" && pattern[i + 1] === "*") {
			out += pattern[i + 2] === "/" ? "(?:.*/)?" : ".*";
			i += pattern[i + 2] === "/" ? 2 : 1;
		} else if (c === "*") out += "[^/]*";
		else if (c === "{") out += "(?:";
		else if (c === "}") out += ")";
		else if (c === ",") out += "|";
		else out += escapeRegExp(c);
	}
	return new RegExp(`^${out}$`);
}

/** Specifiers that can reach `target` from `importer`: relative (with or without extension) and `#`. */
export function specifiersFor(importer: string, target: string): string[] {
	const noExt = target.replace(SOURCE, "");
	const out = new Set<string>();
	if (noExt.startsWith("src/")) {
		const hash = `#${noExt.slice("src/".length)}`;
		out.add(hash);
		if (hash.endsWith("/index")) out.add(hash.slice(0, -"/index".length));
	}
	let rel = posix.relative(posix.dirname(importer), noExt);
	if (!rel.startsWith(".")) rel = `./${rel}`;
	const ext = /\.(?:[cm]?ts|tsx)$/.exec(target)?.[0] ?? ".ts";
	const jsExt = ext.replace("ts", "js").replace("jsx", "js");
	for (const spec of [rel, `${rel}${ext}`, `${rel}${jsExt}`]) out.add(spec);
	if (rel.endsWith("/index")) out.add(rel.slice(0, -"/index".length));
	return [...out];
}

export function createContext(
	project: Project,
	appBaseline: Baseline,
	opts: { dryRun?: boolean } = {},
): UpgradeContext {
	// what an earlier codemod of this upgrade wrote is the CLI's, not the app's
	const ours = new Map<string, string>();
	const baseline: Baseline = {
		async isUnchanged(path, content) {
			return ours.get(path) === hashContent(content) || appBaseline.isUnchanged(path, content);
		},
		problems: () => appBaseline.problems?.() ?? [],
	};
	const report: UpgradeReport = {
		ran: [],
		written: [],
		regenerated: [],
		removed: [],
		kept: [],
		notes: [],
		blocked: [],
	};
	const abs = (path: string) => join(project.root, path);
	// --dry-run: writes and removals land here, so later codemods see earlier ones' edits
	const overlay = new Map<string, string | null>();
	const exists = (path: string) =>
		overlay.has(path) ? overlay.get(path) !== null : existsSync(abs(path));
	const read = async (path: string): Promise<string> => {
		if (overlay.has(path)) {
			const text = overlay.get(path);
			if (text === null || text === undefined)
				throw Object.assign(new Error(`ENOENT: ${path} (removed by this upgrade)`), {
					code: "ENOENT",
				});
			return text;
		}
		return readFile(abs(path), "utf8");
	};
	const unlink = async (path: string) => {
		if (opts.dryRun) overlay.set(path, null);
		else await rm(abs(path));
	};
	const list = async (patterns: string[]) => {
		const found = new Set(
			await glob(patterns, { cwd: project.root, ignore: ["src/generated/**"], dot: true }),
		);
		const matchers = patterns.map(globToRegExp);
		for (const [path, text] of overlay) {
			if (text === null) found.delete(path);
			else if (matchers.some((m) => m.test(path))) found.add(path);
		}
		return [...found].sort();
	};
	let rendered: Promise<Map<string, string>> | undefined;
	const ejected = ejectedPackages(project.config);
	const write = async (path: string, written: string) => {
		// the app owns ejected packages: new code imports its copy, never the package
		const text = SOURCE.test(path) ? pointAtEjected(written, ejected) : written;
		if (!report.written.includes(path)) {
			report.written.push(path);
			const before = exists(path) ? await read(path) : undefined;
			if (before === undefined || (await baseline.isUnchanged(path, before)))
				report.regenerated.push(path);
		}
		ours.set(path, hashContent(text));
		if (opts.dryRun) {
			overlay.set(path, text);
			return;
		}
		await mkdir(dirname(abs(path)), { recursive: true });
		await writeFile(abs(path), text);
	};

	const ctx: UpgradeContext = {
		project,
		baseline,
		report,
		read,
		write,
		list,
		async remove(path) {
			if (!exists(path)) return;
			await unlink(path);
			report.removed.push(path);
		},
		async removeIfUnchanged(path) {
			if (!exists(path)) return "missing";
			const content = await read(path);
			if (await baseline.isUnchanged(path, content)) {
				await unlink(path);
				report.removed.push(path);
				return "removed";
			}
			// only hashes are recorded, so the diff shows the app's version of the file
			const diff = content
				.split("\n")
				.map((line) => `+${line}`)
				.join("\n");
			report.kept.push({ path, diff });
			return "kept";
		},
		async rewriteImports(from, to) {
			const pattern = new RegExp(`(["'])${escapeRegExp(from)}(?=(?:/[^"']*)?\\1)`, "g");
			let changed = 0;
			for (const path of await list(SOURCE_GLOBS)) {
				const text = await read(path);
				const next = text.replace(pattern, `$1${to}`);
				if (next !== text) {
					await write(path, next);
					changed++;
				}
			}
			return changed;
		},
		async renderCurrent(path) {
			const { name, orm, database, auth, authMethods, addons, packageManager } = project.config;
			rendered ??= renderApp({ name, orm, database, auth, authMethods, addons, packageManager });
			return (await rendered).get(currentPath(path));
		},
		async regenerate(path) {
			const next = await ctx.renderCurrent(path);
			if (next === undefined) {
				// no longer generated, but still imported: removing it would break the importer
				const importers: string[] = [];
				for (const other of await list(SOURCE_GLOBS)) {
					if (other === path) continue;
					const text = await read(other);
					if (specifiersFor(other, path).some((spec) => importsOf(text, spec)))
						importers.push(other);
				}
				if (importers.length > 0) {
					report.notes.push(`${path} was kept: ${importers.join(", ")} import it.`);
					return "kept";
				}
				return ctx.removeIfUnchanged(path);
			}
			await write(path, next);
			return "written";
		},
		async addDependency(name, range, { dev = false } = {}) {
			if (ejected.includes(name.replace(/^@tatara\//, ""))) {
				const note = `${name} is ejected; it was not added (its code is in src/ejected)`;
				if (!report.notes.includes(note)) report.notes.push(note);
				return;
			}
			const pkg = JSON.parse(await read("package.json")) as Record<
				string,
				Record<string, string> | undefined
			>;
			const key = dev ? "devDependencies" : "dependencies";
			pkg[key] = { ...pkg[key], [name]: range };
			await write("package.json", `${JSON.stringify(pkg, null, "\t")}\n`);
		},
	};
	return ctx;
}
