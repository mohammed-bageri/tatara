import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { hashContent, hashFiles, hashGeneratedFiles } from "./hashes.ts";

function tree(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "tatara-hashes-"));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

describe("hashGeneratedFiles", () => {
	it("hashes every generated file, including env templates, modules and prisma models", async () => {
		const root = tree({
			"src/core/http/app.ts": "export const a = 1;\n",
			"src/modules/x/routes/x.routes.ts": "export {};\n",
			"tests/helpers/api.ts": "export {};\n",
			".env.example": "PORT=3000\n",
			".env.test": "PORT=3001\n",
			"prisma/models/user.prisma": "model User {}\n",
			"src/generated/routes.ts": "export {};\n",
			"tatara.json": "{}\n",
			".env": "SECRET=1\n",
			"node_modules/x/index.js": "",
			"pnpm-lock.yaml": "",
			"drizzle/0000_init.sql": "",
		});
		expect(Object.keys(await hashGeneratedFiles(root)).sort()).toEqual([
			".env.example",
			".env.test",
			"prisma/models/user.prisma",
			"src/core/http/app.ts",
			"src/modules/x/routes/x.routes.ts",
			"tests/helpers/api.ts",
		]);
	});

	it("uses forward slashes on every platform", async () => {
		const root = tree({ "src/core/http/app.ts": "x\n" });
		for (const key of Object.keys(await hashGeneratedFiles(root))) expect(key).not.toContain("\\");
	});
});

describe("hashFiles", () => {
	it("hashes only the given paths that exist", async () => {
		const root = tree({ "src/modules/a.ts": "a\n", "src/modules/mine.ts": "mine\n" });
		expect(await hashFiles(root, ["src/modules/a.ts", "src/gone.ts"])).toEqual({
			"src/modules/a.ts": hashContent("a\n"),
		});
	});
});

describe("hashContent", () => {
	it("is stable for the same content", () => expect(hashContent("a\n")).toBe(hashContent("a\n")));
	it("changes when one byte changes", () =>
		expect(hashContent("a\n")).not.toBe(hashContent("b\n")));
	it("is labelled sha256", () => expect(hashContent("a")).toMatch(/^sha256-/));
	it("ignores CRLF line endings", () =>
		expect(hashContent("a\r\nb\r\n")).toBe(hashContent("a\nb\n")));
});
