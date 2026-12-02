import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "../project/config.ts";
import { hashContent } from "../project/hashes.ts";
import { printStatus, status } from "./status.ts";

function app(files: Record<string, string>, recorded?: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "tatara-status-"));
	const config = {
		version: "0.24.0",
		name: "app",
		orm: "none",
		database: "none",
		auth: "none",
		authMethods: [],
		addons: [],
		packageManager: "pnpm",
		...(recorded ? { generated: { cli: "0.24.0", files: recorded } } : {}),
	};
	for (const [path, text] of Object.entries({ ...files, "tatara.json": JSON.stringify(config) })) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return loadProject(root);
}

describe("status", () => {
	it("compares each recorded file with the disk", async () => {
		const project = app(
			{
				"src/core/a.ts": "a\n",
				".env.example": "PORT=1\n",
				"src/modules/mine.ts": "mine\n",
			},
			{
				"src/core/a.ts": hashContent("a\n"),
				".env.example": hashContent("PORT=3000\n"),
				"src/core/gone.ts": hashContent("gone\n"),
			},
		);
		const report = await status(project);
		expect(report.files).toEqual([
			{ path: ".env.example", status: "customised" },
			{ path: "src/core/a.ts", status: "unchanged" },
			{ path: "src/core/gone.ts", status: "missing" },
		]);
		const lines: string[] = [];
		printStatus(report, { log: (l) => lines.push(l) });
		const out = lines.join("\n");
		expect(out).toContain("1 unchanged, 1 customised, 1 missing");
		expect(out).toContain(".env.example");
		expect(out).not.toContain("src/core/a.ts");
	});

	it("says when there is nothing recorded", async () => {
		const lines: string[] = [];
		printStatus(await status(app({})), { log: (l) => lines.push(l) });
		expect(lines.join("\n")).toContain("no generated record");
	});
});
