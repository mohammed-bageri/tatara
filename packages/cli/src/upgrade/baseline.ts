import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { x } from "tinyexec";
import { renderApp } from "../engine/generate.ts";
import { OptionsError, validateOptions } from "../engine/resolve.ts";
import { cliVersion } from "../paths.ts";
import { biomeEntry, runBiome } from "../project/biome.ts";
import type { Project, ProjectConfig } from "../project/config.ts";
import { hashContent, hashGeneratedFiles } from "../project/hashes.ts";
import { currentPath } from "./moves.ts";

export type FileHashes = Record<string, string>;

export interface Baseline {
	/** True when `content` is what tatara generated for `path` (recorded, or in a released template). */
	isUnchanged(path: string, content: string): Promise<boolean>;
	/** Why some comparisons could not be made (e.g. offline); those files counted as changed. */
	problems?(): string[];
}

export interface BaselineDeps {
	releasedVersions: () => Promise<string[]>;
	releaseBaseline: (version: string, config: ProjectConfig) => Promise<FileHashes>;
	cliVersion: string;
	/** Paths this CLI generates differently for `a` and `b` (default: renders both). */
	differingPaths: (a: ProjectConfig, b: ProjectConfig) => Promise<Set<string>>;
}

const defaultCacheDir = () =>
	join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "tatara", "baselines");

function parseVersion(v: string): { core: number[]; pre: string[] } {
	const [main = "", ...rest] = (v.replace(/^v/, "").split("+")[0] ?? "").split("-");
	const pre = rest.join("-");
	return {
		core: main.split(".").map((n) => Number.parseInt(n, 10) || 0),
		pre: pre ? pre.split(".") : [],
	};
}

/** Semver precedence: `1.0.0-alpha < 1.0.0-alpha.1 < 1.0.0-beta < 1.0.0`; build metadata ignored. */
export function compareVersions(a: string, b: string): number {
	const pa = parseVersion(a);
	const pb = parseVersion(b);
	for (let i = 0; i < 3; i++) {
		const d = (pa.core[i] ?? 0) - (pb.core[i] ?? 0);
		if (d !== 0) return d;
	}
	if (pa.pre.length === 0 || pb.pre.length === 0) return pb.pre.length - pa.pre.length;
	for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
		const x = pa.pre[i];
		const y = pb.pre[i];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const nx = /^\d+$/.test(x);
		const ny = /^\d+$/.test(y);
		if (nx && ny && Number(x) !== Number(y)) return Number(x) - Number(y);
		if (nx !== ny) return nx ? -1 : 1;
		if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

/** A plain release number: anything else (git URL, path, alias) would make npx run other code. */
const SEMVER = /^\d+\.\d+\.\d+$/;

function assertReleaseVersion(version: string): void {
	if (!SEMVER.test(version))
		throw new Error(`refusing to render "${version}": not a @tatara/cli release number`);
}

/** Published @tatara/cli versions, without prereleases such as 0.0.0-stage. */
export async function releasedVersions(): Promise<string[]> {
	const res = await fetch("https://registry.npmjs.org/@tatara%2fcli");
	if (!res.ok) throw new Error(`npm registry answered ${res.status}`);
	const body = (await res.json()) as { versions?: Record<string, unknown> };
	return Object.keys(body.versions ?? {})
		.filter((v) => /^\d+\.\d+\.\d+$/.test(v))
		.sort(compareVersions);
}

function newFlags(config: ProjectConfig): string[] {
	return [
		"--orm",
		config.orm,
		"--db",
		config.database,
		"--auth",
		config.auth,
		...(config.authMethods.length ? ["--auth-methods", config.authMethods.join(",")] : []),
		...(config.addons.length ? ["--addons", config.addons.join(",")] : []),
		"--pm",
		config.packageManager,
	];
}

/** Templates contain the app name, so the release must render an app with the same name. */
export function renderTarget(base: string, config: ProjectConfig): string {
	return join(base, config.name);
}

/** What `@tatara/cli@<version> new` writes for these options (not installed, not formatted). */
export async function renderRelease(version: string, config: ProjectConfig): Promise<string> {
	assertReleaseVersion(version);
	const dir = renderTarget(await mkdtemp(join(tmpdir(), `tatara-${version}-`)), config);
	const res = await x(
		"npx",
		[
			"--yes",
			// the package is @tatara/cli but its binary is `tatara`
			"--package",
			`@tatara/cli@${version}`,
			"--",
			"tatara",
			"new",
			dir,
			...newFlags(config),
			"--yes",
			"--no-install",
			"--no-git",
		],
		{
			throwOnError: false,
			// outside any project, so npx downloads the release instead of a local @tatara/cli
			nodeOptions: { cwd: dirname(dir), env: { ...process.env, TATARA_CLI_SPEC: undefined } },
		},
	);
	if (res.exitCode !== 0) {
		throw new Error(
			`@tatara/cli@${version} could not generate these options: ${res.stderr.slice(-300)}`,
		);
	}
	return dir;
}

function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * Hashes of the files `@tatara/cli@<version>` generates for `config`. With `formatWith`
 * (an app root), files are first formatted with that app's Biome and biome.json, so formatting
 * differences don't count as changes. Cached on disk.
 */
export interface BiomeFormatter {
	/** contents of the app's biome.json */
	config: string;
	/** installed @biomejs/biome version */
	version: string;
}

export function baselineCacheKey(
	version: string,
	config: ProjectConfig,
	biome?: BiomeFormatter,
): string {
	const inputs = JSON.stringify({ name: config.name, flags: newFlags(config) });
	const format = biome ? `-fmt-${digest(`${biome.version}\n${biome.config}`)}` : "";
	// v2: every generated file is hashed, not only src/core and src/apps
	return `v2-${version}-${digest(inputs)}${format}`;
}

async function appBiome(appRoot: string): Promise<BiomeFormatter | undefined> {
	const configFile = join(appRoot, "biome.json");
	const pkgFile = join(appRoot, "node_modules", "@biomejs", "biome", "package.json");
	if (!existsSync(configFile) || !biomeEntry(appRoot)) return undefined;
	const { version } = JSON.parse(await readFile(pkgFile, "utf8")) as { version: string };
	return { config: await readFile(configFile, "utf8"), version };
}

/**
 * Hashes of the files `@tatara/cli@<version>` generates for `config`. With `formatWith`
 * (an app root with Biome installed), files are first formatted with that app's Biome and
 * biome.json, so formatting differences don't count as changes. Cached on disk.
 */
export async function releaseBaseline(
	version: string,
	config: ProjectConfig,
	opts: {
		formatWith?: string;
		/** renders the release into a folder (default: `npx @tatara/cli@<version> new`) */
		render?: typeof renderRelease;
		cacheDir?: string;
	} = {},
): Promise<FileHashes> {
	assertReleaseVersion(version);
	const cacheDir = opts.cacheDir ?? defaultCacheDir();
	const biome = opts.formatWith ? await appBiome(opts.formatWith) : undefined;
	const cacheFile = join(cacheDir, `${baselineCacheKey(version, config, biome)}.json`);
	if (existsSync(cacheFile)) return JSON.parse(await readFile(cacheFile, "utf8")) as FileHashes;

	const dir = await (opts.render ?? renderRelease)(version, config);
	if (biome && opts.formatWith) {
		await cp(join(opts.formatWith, "biome.json"), join(dir, "biome.json"));
		const res = await runBiome(opts.formatWith, ["check", "--write", "."], dir);
		// exit 1 can mean lint findings Biome won't fix; only a missing or crashing Biome is fatal
		if (!res || (res.exitCode !== 0 && res.exitCode !== 1)) {
			throw new Error(
				`could not format the ${version} baseline with the app's Biome: ${res?.stderr.slice(-300) ?? "not installed"}`,
			);
		}
	}
	const hashes = await hashGeneratedFiles(dir);
	mkdirSync(cacheDir, { recursive: true });
	await writeFile(cacheFile, JSON.stringify(hashes));
	return hashes;
}

/**
 * The nearest options `tatara new` accepts, for a tatara.json no release can generate (written by
 * hand, e.g. better-auth with only "orgs"); undefined when the options are valid or no fix is known.
 */
export function renderableOptions(
	config: ProjectConfig,
): { config: ProjectConfig; invalid: string; change: string } | undefined {
	const problem = (options: ProjectConfig) => {
		try {
			validateOptions(options);
			return undefined;
		} catch (error) {
			if (error instanceof OptionsError) return error.message;
			throw error;
		}
	};
	const invalid = problem(config);
	if (!invalid) return undefined;
	let next: ProjectConfig | undefined;
	let change = "";
	if (config.auth === "better-auth" && config.authMethods.every((m) => m === "orgs")) {
		next = { ...config, authMethods: ["password", ...config.authMethods] };
		change = 'auth method "password" added';
	} else if (config.auth !== "better-auth" && config.authMethods.length > 0) {
		next = { ...config, authMethods: [] };
		change = "auth methods dropped";
	}
	if (!next || problem(next)) return undefined;
	return { config: next, invalid, change };
}

async function differingPaths(a: ProjectConfig, b: ProjectConfig): Promise<Set<string>> {
	const [left, right] = await Promise.all([renderApp(a), renderApp(b)]);
	const out = new Set<string>();
	for (const path of new Set([...left.keys(), ...right.keys()]))
		if (left.get(path) !== right.get(path)) out.add(path);
	return out;
}

/** Releases rendered at once when the first candidates don't match. */
const CONCURRENCY = 4;

const firstLine = (error: unknown) =>
	String((error as Error)?.message ?? error).split("\n")[0] ?? "";

/**
 * Recorded hashes first; then the release the app was last generated with; then every other
 * release between the app's version and this CLI's, newest first, a few at a time and only until
 * one matches. A release that can't be rendered (offline, or options it doesn't support) matches
 * nothing, so the file counts as changed and is kept.
 */
export function createBaseline(project: Project, deps?: Partial<BaselineDeps>): Baseline {
	const resolved: BaselineDeps = {
		releasedVersions,
		releaseBaseline: (version, config) =>
			releaseBaseline(version, config, { formatWith: project.root }),
		cliVersion: cliVersion(),
		differingPaths,
		...deps,
	};
	// releases render the nearest valid options; files those change can't be compared
	const substitute = renderableOptions(project.config);
	const renderConfig = substitute?.config ?? project.config;
	let affected: Promise<Set<string>> | undefined;
	const substituted = new Set<string>();
	const uncompared = new Set<string>();
	const recorded = project.config.generated?.files ?? {};
	const from = project.config.version;
	const first = [...new Set([project.config.generated?.cli ?? from, from])];
	const loaded = new Map<string, Promise<FileHashes>>();
	const failed = new Map<string, string>();
	let listed: Promise<string[]> | undefined;
	let listError: string | undefined;

	const load = (version: string) => {
		let hashes = loaded.get(version);
		if (!hashes) {
			hashes = resolved.releaseBaseline(version, renderConfig).catch((error: unknown) => {
				failed.set(version, firstLine(error));
				return {};
			});
			loaded.set(version, hashes);
		}
		return hashes;
	};
	// tatara.json is app-controlled: only versions the registry lists are ever passed to npx
	const published = () => {
		listed ??= resolved.releasedVersions().then(
			(all) => all.filter((v) => SEMVER.test(v)),
			(error: unknown) => {
				listError = firstLine(error);
				return [];
			},
		);
		return listed;
	};
	/** Version batches to render, in order: the app's own releases, then the rest newest first. */
	const batches = async (): Promise<string[][]> => {
		const all = await published();
		const own = first.filter((v) => all.includes(v));
		const rest = all
			.filter(
				(v) =>
					!own.includes(v) &&
					compareVersions(v, from) >= 0 &&
					compareVersions(v, resolved.cliVersion) <= 0,
			)
			.sort((a, b) => compareVersions(b, a));
		const out = own.length > 0 ? [own] : [];
		for (let i = 0; i < rest.length; i += CONCURRENCY) out.push(rest.slice(i, i + CONCURRENCY));
		return out;
	};
	const matches = async (versions: string[], path: string, hash: string) =>
		(await Promise.all(versions.map(load))).some((files) => files[path] === hash);

	return {
		async isUnchanged(path, content) {
			const hash = hashContent(content);
			if (recorded[path] === hash) return true;
			if (substitute) {
				affected ??= resolved.differingPaths(project.config, substitute.config);
				const paths = await affected;
				if (paths.has(path) || paths.has(currentPath(path))) {
					substituted.add(path);
					return false;
				}
			}
			for (const batch of await batches()) if (await matches(batch, path, hash)) return true;
			if (listError || failed.size > 0) uncompared.add(path);
			return false;
		},
		problems() {
			const out: string[] = [];
			const files = (paths: Set<string>) =>
				paths.size > 0 ? ` Kept as changed, not compared: ${[...paths].sort().join(", ")}.` : "";
			if (substitute)
				out.push(
					`No tatara release generates tatara.json's options (${substitute.invalid}), so releases were rendered with ${substitute.change}; files that changes were compared only with tatara.json's record.${files(substituted)}`,
				);
			if (listError)
				out.push(
					`Could not list tatara releases (${listError}): files not recorded in tatara.json counted as changed.${files(uncompared)}`,
				);
			else if (failed.size > 0)
				out.push(
					`Could not render tatara ${[...failed.keys()].join(", ")} to compare against (${[...failed.values()][0]}): files matching only those counted as changed.${files(uncompared)}`,
				);
			return out;
		},
	};
}
