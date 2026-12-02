import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pc from "picocolors";
import type { Project } from "../project/config.ts";
import { hashContent } from "../project/hashes.ts";

export type FileStatus = "unchanged" | "customised" | "missing";

export interface StatusReport {
	/** CLI version that last recorded the hashes (undefined: the app has no record) */
	cli?: string;
	files: { path: string; status: FileStatus }[];
}

/** Compares every file tatara recorded in tatara.json with what is on disk now. */
export async function status(project: Project): Promise<StatusReport> {
	const generated = project.config.generated;
	const files: StatusReport["files"] = [];
	for (const [path, hash] of Object.entries(generated?.files ?? {}).sort(([a], [b]) =>
		a.localeCompare(b),
	)) {
		const full = join(project.root, path);
		if (!existsSync(full)) files.push({ path, status: "missing" });
		else
			files.push({
				path,
				status: hashContent(await readFile(full, "utf8")) === hash ? "unchanged" : "customised",
			});
	}
	return { cli: generated?.cli, files };
}

export function printStatus(
	report: StatusReport,
	opts: { all?: boolean; log?: (line: string) => void } = {},
): void {
	const log = opts.log ?? console.log;
	if (report.cli === undefined) {
		log(pc.yellow("tatara.json has no generated record: run tatara upgrade to create one."));
		return;
	}
	const count = (s: FileStatus) => report.files.filter((f) => f.status === s).length;
	log(
		`${report.files.length} files tracked (recorded by tatara ${report.cli}): ${count("unchanged")} unchanged, ${count("customised")} customised, ${count("missing")} missing`,
	);
	for (const { path, status } of report.files) {
		if (status === "customised") log(pc.yellow(`  customised  ${path}`));
		else if (status === "missing") log(pc.red(`  missing     ${path}`));
		else if (opts.all) log(pc.dim(`  unchanged   ${path}`));
	}
}
