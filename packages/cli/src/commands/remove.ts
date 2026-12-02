import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseDocument } from "yaml";
import { isFrameworkTest, renderApp } from "../engine/generate.ts";
import { dependentsOf, OptionsError, validateOptions } from "../engine/resolve.ts";
import { FEATURES } from "../features/index.ts";
import type { Addon } from "../features/types.ts";
import { cliVersion } from "../paths.ts";
import { loadProject, type Project, type ProjectConfig } from "../project/config.ts";
import { hashFiles } from "../project/hashes.ts";
import { type Baseline, createBaseline } from "../upgrade/baseline.ts";
import { optionsOf } from "./add.ts";
import { sync } from "./sync.ts";
import { biomeFormat, pmInstall } from "./upgrade.ts";

export interface RemoveReport {
	removed: string[];
	/** files only the add-ons generated, deleted because the app never changed them */
	deleted: string[];
	/** generated files the add-ons contributed to, rewritten without them (the app never changed them) */
	written: string[];
	/** files the app changed, with the add-ons' lines taken out */
	edited: string[];
	/** files the app changed that still hold the add-ons' code: remove it by hand */
	manual: string[];
	packages: string[];
	env: string[];
	services: string[];
	notes: string[];
}

export interface RemoveOptions {
	dryRun?: boolean;
	baseline?: Baseline;
	runInstall?: (project: Project) => Promise<void>;
	runSync?: (project: Project) => Promise<unknown>;
	formatFile?: (file: string, project: Project) => Promise<void>;
}

type PackageJson = Record<string, unknown> & {
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	scripts?: Record<string, string>;
};

const ENV_FILES = [".env.example", ".env.test"];
const ENV_MODULE = "src/core/config/env.ts";

const envKeyOf = (line: string) => /^#?\s*([A-Z0-9_]+)=/.exec(line)?.[1];

/** `text` without the lines setting `keys` (commented out or not) and the comment above each. */
export function withoutEnv(text: string, keys: Set<string>, comments: Set<string>): string {
	const lines = text.split("\n");
	const drop = new Set<number>();
	lines.forEach((line, i) => {
		const key = envKeyOf(line);
		if (!key || !keys.has(key)) return;
		drop.add(i);
		const above = lines[i - 1];
		if (above !== undefined && comments.has(above) && !envKeyOf(above)) drop.add(i - 1);
	});
	return lines.filter((_, i) => !drop.has(i)).join("\n");
}

/** The env module without the schema entries of `keys` (an entry may wrap over several lines). */
export function withoutEnvSchema(text: string, keys: Set<string>): string {
	const lines = text.split("\n");
	const out: string[] = [];
	let dropping = false;
	for (const line of lines) {
		const key = /^\t\t([A-Z0-9_]+):/.exec(line)?.[1];
		if (key) dropping = keys.has(key);
		else if (/^\t\S/.test(line)) dropping = false;
		if (!dropping) out.push(line);
	}
	return out.join("\n");
}

function packageNames(json: string | undefined, field: keyof PackageJson): Record<string, string> {
	if (!json) return {};
	return ((JSON.parse(json) as PackageJson)[field] as Record<string, string> | undefined) ?? {};
}

/**
 * The app's package.json without the packages and scripts only the add-ons brought. A script the
 * app changed stays.
 */
function withoutPackages(current: string, old: string, now: string, removed: string[]): string {
	const pkg = JSON.parse(current) as PackageJson;
	for (const field of ["dependencies", "devDependencies", "scripts"] as const) {
		const had = packageNames(old, field);
		const keep = packageNames(now, field);
		const mine = pkg[field];
		if (!mine) continue;
		for (const name of Object.keys(had)) {
			if (name in keep || !(name in mine)) continue;
			if (field === "scripts" && mine[name] !== had[name]) continue;
			delete mine[name];
			if (field !== "scripts") removed.push(name);
		}
	}
	return `${JSON.stringify(pkg, null, "\t")}\n`;
}

const allowed = (text: string | undefined) =>
	new Set([...(text ?? "").matchAll(/^ {2}"?([^":\s]+)"?: true$/gm)].map((m) => m[1] as string));

/** pnpm-workspace.yaml without the install scripts only the add-ons needed. */
function withoutBuilds(current: string, old: string | undefined, now: string | undefined): string {
	const keep = allowed(now);
	const drop = [...allowed(old)].filter((name) => !keep.has(name));
	const lines = current
		.split("\n")
		.filter((line) => !drop.some((name) => new RegExp(`^ {2}"?${name}"?: true$`).test(line)));
	const header = lines.indexOf("allowBuilds:");
	if (header >= 0 && !/^\s+\S/.test(lines[header + 1] ?? "")) lines[header] = "allowBuilds: {}";
	return lines.join("\n");
}

const composeKeys = (text: string | undefined, section: "services" | "volumes") => {
	if (!text) return [];
	const value = parseDocument(text).get(section) as { items?: { key: { value?: unknown } }[] };
	return (value?.items ?? []).map((item) => String(item.key?.value ?? item.key));
};

/** compose.yaml without the services and volumes only the add-ons declared. */
function withoutCompose(current: string, old: string | undefined, now: string | undefined): string {
	const doc = parseDocument(current);
	for (const section of ["services", "volumes"] as const) {
		const keep = new Set(composeKeys(now, section));
		for (const name of composeKeys(old, section)) {
			if (keep.has(name) || !doc.hasIn([section, name])) continue;
			doc.deleteIn([section, name]);
		}
		const left = doc.get(section) as { items?: unknown[] } | undefined;
		if (left && left.items?.length === 0) doc.delete(section);
	}
	return doc.toString({ lineWidth: 0 });
}

/** Line blocks of `old` that `now` lacks (an LCS diff); undefined when `now` also adds lines. */
function removedBlocks(old: string, now: string): string[][] | undefined {
	const a = old.split("\n");
	const b = now.split("\n");
	const width = b.length + 1;
	// lcs[i * width + j]: longest common subsequence of a[i..] and b[j..]
	const lcs = new Int32Array((a.length + 1) * width);
	const at = (i: number, j: number) => lcs[i * width + j] ?? 0;
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			lcs[i * width + j] =
				a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
	const blocks: string[][] = [];
	let block: string[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			if (block.length > 0) blocks.push(block);
			block = [];
			i++;
			j++;
		} else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) {
			block.push(a[i] ?? "");
			i++;
		} else if ((b[j] ?? "").trim() === "") {
			j++;
		} else {
			return undefined;
		}
	}
	if (block.length > 0) blocks.push(block);
	return blocks.map((lines) => lines.filter((l) => l.trim() !== "")).filter((l) => l.length > 0);
}

/**
 * `current` (a file the app changed) without the lines the add-ons contributed: each removed block
 * must appear exactly once, whole, or line by line where every line is distinctive and unique.
 * Undefined when that can't be done safely.
 */
export function withoutContributions(
	current: string,
	old: string,
	now: string,
): string | undefined {
	const blocks = removedBlocks(old, now);
	if (!blocks) return undefined;
	let lines = current.split("\n");
	const trimmed = () => lines.map((l) => l.trim());
	for (const block of blocks) {
		const want = block.map((l) => l.trim());
		const t = trimmed();
		const starts = t.flatMap((_, i) => (want.every((w, k) => t[i + k] === w) ? [i] : []));
		if (starts.length === 1) {
			const at = starts[0] as number;
			lines = [...lines.slice(0, at), ...lines.slice(at + want.length)];
			continue;
		}
		if (starts.length > 1) return undefined;
		// Biome may have reordered imports or the app moved lines: only lines that can't be mistaken
		for (const w of want) {
			const hits = trimmed().flatMap((l, i) => (l === w ? [i] : []));
			if (hits.length !== 1 || !/[A-Za-z]{3}/.test(w) || /^[)}\]]/.test(w)) return undefined;
			lines.splice(hits[0] as number, 1);
		}
	}
	return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Removes add-ons from an app: deletes the files only they generated when the app never changed
 * them, takes their contributions out of shared files, and drops their packages, env, compose
 * services and registries. Refuses while another selected add-on needs one of them.
 */
export async function removeAddons(
	project: Project,
	requested: string[],
	opts: RemoveOptions = {},
): Promise<RemoveReport> {
	const known = Object.values(FEATURES)
		.filter((f) => f.kind === "addon")
		.map((f) => f.id);
	const unknown = requested.filter((a) => !known.includes(a));
	if (unknown.length > 0)
		throw new OptionsError(`${unknown.join(", ")}: not an add-on (add-ons: ${known.join(", ")})`);
	if (project.config.version !== cliVersion())
		throw new OptionsError(
			`The app is on tatara ${project.config.version} and this CLI is ${cliVersion()}: run tatara upgrade first`,
		);
	const before = optionsOf(project.config);
	const absent = requested.filter((a) => !before.addons.includes(a as Addon));
	if (absent.length > 0) throw new OptionsError(`The app doesn't have ${absent.join(", ")}`);
	const remaining = before.addons.filter((a) => !requested.includes(a));
	for (const addon of requested) {
		const needs = dependentsOf(addon, remaining);
		if (needs.length > 0)
			throw new OptionsError(
				`${needs.join(", ")} ${needs.length > 1 ? "need" : "needs"} ${addon}: remove ${needs.length > 1 ? "them" : "it"} too, or keep ${addon}`,
			);
	}
	const after = validateOptions({ ...before, addons: remaining });
	const baseline = opts.baseline ?? createBaseline(project);
	// with tatara's wiring tests, so an app that has them (e2e) loses the add-ons' ones too
	const [old, now] = await Promise.all([
		renderApp(before, { frameworkTests: true }),
		renderApp(after, { frameworkTests: true }),
	]);
	const report: RemoveReport = {
		removed: before.addons.filter((a) => !after.addons.includes(a)),
		deleted: [],
		written: [],
		edited: [],
		manual: [],
		packages: [],
		env: [],
		services: [],
		notes: [],
	};
	const abs = (path: string) => join(project.root, path);
	const read = async (path: string) =>
		existsSync(abs(path)) ? readFile(abs(path), "utf8") : undefined;
	// decide everything first: nothing is written if a check fails halfway
	const writes: [string, string][] = [];
	const deletes: string[] = [];

	const envOf = (text = "") => new Set(text.split("\n").map(envKeyOf).filter(Boolean) as string[]);
	const keep = envOf(now.get(".env.example"));
	const goneKeys = new Set([...envOf(old.get(".env.example"))].filter((k) => !keep.has(k)));
	report.env = [...goneKeys];
	const services = new Set(composeKeys(now.get("compose.yaml"), "services"));
	report.services = composeKeys(old.get("compose.yaml"), "services").filter(
		(s) => !services.has(s),
	);
	const comments = new Set(
		(old.get(".env.example") ?? "").split("\n").filter((l) => l.startsWith("#") && !envKeyOf(l)),
	);

	for (const path of new Set([...old.keys(), ...now.keys()])) {
		const was = old.get(path);
		const next = now.get(path);
		if (path === "tatara.json" || was === next) continue;
		const current = await read(path);
		// a file the add-ons' absence brings in that the app already has is the app's
		if (was === undefined && current !== undefined) continue;
		if (current === undefined) {
			// the app deleted it, or the add-ons' absence brings a file back
			if (next !== undefined && was === undefined && !isFrameworkTest(path)) {
				writes.push([path, next]);
				report.written.push(path);
			}
			continue;
		}
		if (path === "package.json") {
			writes.push([path, withoutPackages(current, was ?? "{}", next ?? "{}", report.packages)]);
			continue;
		}
		if (path === "pnpm-workspace.yaml") {
			const text = withoutBuilds(current, was, next);
			if (text !== current) writes.push([path, text]);
			continue;
		}
		const unchanged = was !== undefined && (await baseline.isUnchanged(path, current));
		if (unchanged) {
			if (next === undefined) {
				deletes.push(path);
				report.deleted.push(path);
			} else {
				writes.push([path, next]);
				report.written.push(path);
			}
			continue;
		}
		let text: string | undefined;
		if (path === "compose.yaml") text = withoutCompose(current, was, next);
		else if (ENV_FILES.includes(path)) text = withoutEnv(current, goneKeys, comments);
		else if (path === ENV_MODULE) text = withoutEnvSchema(current, goneKeys);
		else if (was !== undefined && next !== undefined)
			text = withoutContributions(current, was, next);
		if (text === undefined) report.manual.push(path);
		else if (text !== current) {
			writes.push([path, text]);
			report.edited.push(path);
		}
	}
	const dotEnv = await read(".env");
	if (dotEnv !== undefined) {
		const text = withoutEnv(dotEnv, goneKeys, comments);
		if (text !== dotEnv) writes.push([".env", text]);
	}

	const config = JSON.parse((await read("tatara.json")) ?? "{}") as ProjectConfig;
	const theirs = (JSON.parse(old.get("tatara.json") ?? "{}") as ProjectConfig).registries ?? [];
	const ours = new Set(
		((JSON.parse(now.get("tatara.json") ?? "{}") as ProjectConfig).registries ?? []).map(
			(r) => r.name,
		),
	);
	// a registry the app changed is the app's now
	const dropRegistry = (r: { name: string }) =>
		!ours.has(r.name) &&
		theirs.some((t) => t.name === r.name && JSON.stringify(t) === JSON.stringify(r));
	const registries = (config.registries ?? []).filter((r) => !dropRegistry(r));

	if (
		project.has("db") &&
		report.deleted.some((p) => /\/db\/[^/]+\.schema\.ts$|^prisma\/models\//.test(p))
	)
		report.notes.push(
			"Tables removed from the schema: run `tatara db generate --name remove-<add-on>` to migrate them away.",
		);
	const ejected = report.removed.filter((a) => config.ejected?.[a]);
	if (ejected.length > 0)
		report.notes.push(`src/ejected/${ejected.join(", src/ejected/")} stays: delete it by hand.`);
	if (report.services.length > 0)
		report.notes.push(
			"Stop the removed services' containers: `docker compose up -d --remove-orphans`.",
		);
	if (report.manual.length > 0)
		report.notes.push(
			"Those files are yours: take out the add-on's code by hand (compare with a newly generated app without it).",
		);
	if (opts.dryRun) return report;

	for (const [path, text] of writes) {
		await mkdir(dirname(abs(path)), { recursive: true });
		await writeFile(abs(path), text);
	}
	for (const path of deletes) {
		await rm(abs(path), { force: true });
		await pruneEmptyDirs(project.root, dirname(path));
	}
	const format = opts.formatFile ?? biomeFormat;
	for (const [path] of writes) if (!path.startsWith(".env")) await format(path, project);

	const hashes = await hashFiles(project.root, report.written);
	const files = { ...(config.generated?.files ?? {}) };
	for (const path of report.deleted) delete files[path];
	for (const path of report.written) if (hashes[path]) files[path] = hashes[path];
	const nextConfig: ProjectConfig = {
		...config,
		registries,
		addons: after.addons,
		generated: { cli: config.generated?.cli ?? config.version, files },
	};
	if (registries.length === 0) delete nextConfig.registries;
	await writeFile(abs("tatara.json"), `${JSON.stringify(nextConfig, null, "\t")}\n`);
	await format("tatara.json", project);

	await (opts.runInstall ?? pmInstall)(project);
	await (opts.runSync ?? sync)(loadProject(project.root));
	return report;
}

/** Removes `dir` and its parents while they are empty, up to the app root. */
async function pruneEmptyDirs(root: string, dir: string): Promise<void> {
	for (let d = dir; d && d !== "." && d !== "/"; d = dirname(d)) {
		const full = join(root, d);
		if (!existsSync(full) || (await readdir(full)).length > 0) return;
		await rmdir(full);
	}
}
