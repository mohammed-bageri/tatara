import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { binEntry } from "./bin.ts";

function install(root: string, pkg: string, bin: unknown, file?: string) {
	const dir = join(root, "node_modules", pkg);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg, bin }));
	if (file) writeFileSync(join(dir, file), "");
	return dir;
}

describe("binEntry", () => {
	it("resolves a string bin and a named bin to the package's JS entry, not .bin", () => {
		const root = mkdtempSync(join(tmpdir(), "tatara-bin-"));
		const prisma = install(root, "prisma", { prisma: "build/index.js" });
		mkdirSync(join(prisma, "build"));
		writeFileSync(join(prisma, "build/index.js"), "");
		const kit = install(root, "drizzle-kit", "bin.cjs", "bin.cjs");
		expect(binEntry(root, "prisma")).toBe(join(prisma, "build/index.js"));
		expect(binEntry(root, "drizzle-kit")).toBe(join(kit, "bin.cjs"));
	});

	it("is undefined when the package, the bin or its file is missing", () => {
		const root = mkdtempSync(join(tmpdir(), "tatara-bin-"));
		install(root, "a", { other: "x.js" }, "x.js");
		install(root, "b", "gone.js");
		expect(binEntry(root, "missing")).toBeUndefined();
		expect(binEntry(root, "a")).toBeUndefined();
		expect(binEntry(root, "b")).toBeUndefined();
	});
});
