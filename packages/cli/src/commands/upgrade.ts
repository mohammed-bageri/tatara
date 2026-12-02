import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import pc from "picocolors";
import { x } from "tinyexec";
import { cliVersion as installedCliVersion, templateVersions, versionOf } from "../paths.ts";
import { pmCommands } from "../pm.ts";
import { runBiome } from "../project/biome.ts";
import {
	isTataraSchemaUrl,
	type Project,
	type ProjectConfig,
	schemaUrl,
} from "../project/config.ts";
import { hashFiles } from "../project/hashes.ts";
import { type Baseline, compareVersions, createBaseline } from "../upgrade/baseline.ts";
import { CODEMODS, type Codemod } from "../upgrade/codemods.ts";
import { createContext, type UpgradeContext, type UpgradeReport } from "../upgrade/context.ts";
import { currentPath } from "../upgrade/moves.ts";
import { sync } from "./sync.ts";

export interface UpgradeOptions {
	dryRun?: boolean;
	codemods?: readonly Codemod[];
	cliVersion?: string;
	baseline?: Baseline;
	runSync?: (project: Project) => Promise<unknown>;
	/** installs after package.json changed (default: the app's package manager) */
	runInstall?: (project: Project) => Promise<void>;
	/** formats a file in the app (default: the app's own Biome, when installed) */
	formatFile?: (file: string, project: Project) => Promise<void>;
	/** templates/versions.json of a release (default: from unpkg) */
	releaseVersions?: (version: string) => Promise<Record<string, string>>;
}

export async function pmInstall(project: Project): Promise<void> {
	const [cmd = "pnpm", ...args] = pmCommands(project.config.packageManager).install;
	const res = await x(cmd, args, {
		throwOnError: false,
		nodeOptions: { cwd: project.root, stdio: "inherit" },
	});
	if (res.exitCode !== 0)
		throw new Error(`${cmd} ${args.join(" ")} failed; fix it, then run the command again`);
}

/** templates/versions.json of a published @tatara/cli release. */
export async function releaseTemplateVersions(version: string): Promise<Record<string, string>> {
	const res = await fetch(`https://unpkg.com/@tatara/cli@${version}/templates/versions.json`);
	if (!res.ok) throw new Error(`unpkg answered ${res.status}`);
	return (await res.json()) as Record<string, string>;
}

/** Raises every @tatara/* library the app depends on to the range `rangeOf` gives. */
async function bumpPackages(
	ctx: UpgradeContext,
	rangeOf: (name: string) => string | undefined,
): Promise<void> {
	const pkg = JSON.parse(await ctx.read("package.json")) as {
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};
	for (const dev of [false, true]) {
		for (const [name, range] of Object.entries(
			(dev ? pkg.devDependencies : pkg.dependencies) ?? {},
		)) {
			// the app picks the CLI it upgrades with
			if (!name.startsWith("@tatara/") || name === "@tatara/cli") continue;
			const next = rangeOf(name);
			if (next === undefined) continue;
			// raise plain ^x.y.z ranges only; pins, file: specs and newer ranges are the app's choice
			const current = /^\^(\d+\.\d+\.\d+)$/.exec(range)?.[1];
			const shipped = /^\^(\d+\.\d+\.\d+)$/.exec(next)?.[1];
			if (!current || !shipped || compareVersions(current, shipped) >= 0) continue;
			await ctx.addDependency(name, next, { dev });
		}
	}
}

export async function biomeFormat(file: string, project: Project): Promise<void> {
	await runBiome(project.root, ["check", "--write", file], project.root);
}

/**
 * The recorded hashes stay what tatara generated: files the app changed keep their old (generated)
 * hash, and only files this upgrade wrote or removed are updated.
 */
async function nextRecord(
	project: Project,
	report: UpgradeReport,
): Promise<Record<string, string>> {
	const record = { ...(project.config.generated?.files ?? {}) };
	for (const path of report.removed) delete record[path];
	const current = await hashFiles(
		project.root,
		report.regenerated.filter((path) => path !== "tatara.json"),
	);
	for (const path of report.regenerated) {
		const hash = current[path];
		if (hash) record[path] = hash;
	}
	return record;
}

/**
 * Runs the codemods between the app's tatara version and this CLI's, then syncs and records the
 * new version and file hashes. A failing codemod stops the upgrade before the version is recorded.
 */
export async function upgrade(project: Project, opts: UpgradeOptions = {}): Promise<UpgradeReport> {
	const target = opts.cliVersion ?? installedCliVersion();
	const from = project.config.version;
	const ctx = createContext(project, opts.baseline ?? createBaseline(project), {
		dryRun: opts.dryRun,
	});
	const due = [...(opts.codemods ?? CODEMODS)]
		.filter((m) => compareVersions(m.version, from) > 0 && compareVersions(m.version, target) <= 0)
		.sort((a, b) => compareVersions(a.version, b.version));

	// the app is at most as new as the last codemod before the first blocked one
	let reached = target;
	for (const mod of due) {
		const blockedBefore = ctx.report.blocked.length;
		try {
			await mod.run(ctx);
		} catch (error) {
			throw new Error(`codemod ${mod.id} (${mod.version}) failed: ${(error as Error).message}`, {
				cause: error,
			});
		}
		ctx.report.ran.push(mod.id);
		if (ctx.report.blocked.length > blockedBefore && reached === target) {
			const previous = due.slice(0, due.indexOf(mod)).at(-1);
			reached = previous?.version ?? from;
		}
	}
	// packages must not get ahead of the code: a blocked codemod leaves the app on `reached`
	if (reached === target) {
		const known = templateVersions();
		await bumpPackages(ctx, (name) => (name in known ? versionOf(name) : undefined));
	} else if (reached !== from) {
		const shipped = await (opts.releaseVersions ?? releaseTemplateVersions)(reached).catch(
			() => undefined,
		);
		if (shipped)
			await bumpPackages(ctx, (name) => (shipped[name] ? `^${shipped[name]}` : undefined));
		else
			ctx.report.notes.push(
				`@tatara/* packages were not raised: could not read what tatara ${reached} ships; they are raised once the blocked codemods run.`,
			);
	}
	for (const note of ctx.baseline.problems?.() ?? [])
		if (!ctx.report.notes.includes(note)) ctx.report.notes.push(note);
	if (opts.dryRun) return ctx.report;

	const format = opts.formatFile ?? biomeFormat;
	for (const path of ctx.report.written) await format(path, project);
	// always: an earlier run may have bumped package.json and then failed to install
	await (opts.runInstall ?? pmInstall)(project);
	await (opts.runSync ?? sync)(project);
	const path = join(project.root, "tatara.json");
	const config = JSON.parse(await readFile(path, "utf8")) as ProjectConfig;
	const next: ProjectConfig = {
		...config,
		...(isTataraSchemaUrl(config.$schema) ? { $schema: schemaUrl(reached) } : {}),
		version: reached,
		generated: { cli: reached, files: await nextRecord(project, ctx.report) },
	};
	if (JSON.stringify(next) !== JSON.stringify(config)) {
		await writeFile(path, `${JSON.stringify(next, null, "\t")}\n`);
		// JSON.stringify's layout fails the app's own lint, as in `tatara new`
		await format("tatara.json", project);
	}
	return ctx.report;
}

export function printUpgrade(
	report: UpgradeReport,
	from: string,
	to: string,
	opts: { diff?: boolean; log?: (line: string) => void } = {},
): void {
	const log = opts.log ?? console.log;
	if (report.ran.length === 0 && report.removed.length === 0 && report.kept.length === 0) {
		log(pc.green(`nothing to upgrade (${from} → ${to})`));
		return;
	}
	log(pc.bold(`tatara upgrade ${from} → ${to}`));
	for (const id of report.ran) log(`  ran ${id}`);
	for (const path of report.removed) {
		const to = currentPath(path);
		log(
			pc.dim(
				to !== path && report.written.includes(to)
					? `  moved ${path} to ${to}`
					: `  removed ${path} (now provided by a package)`,
			),
		);
	}
	if (report.kept.length > 0) {
		log(
			pc.yellow(
				`  kept ${report.kept.length} file(s) changed in this app; move the change into options or eject:`,
			),
		);
		for (const { path, diff } of report.kept) {
			log(pc.yellow(`    ${path}`));
			if (opts.diff) log(diff.replace(/^/gm, "      "));
		}
		if (!opts.diff) log(pc.dim("  see the app's version of each: tatara upgrade --dry-run --diff"));
	}
	for (const note of report.notes) log(`  ${note}`);
	if (report.blocked.length > 0)
		log(
			pc.yellow(
				`  ${report.blocked.join(", ")} did not run: make the changes above, then run tatara upgrade again`,
			),
		);
}
