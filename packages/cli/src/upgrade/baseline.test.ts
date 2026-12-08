import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Project, ProjectConfig } from "../project/config.ts";
import { hashContent } from "../project/hashes.ts";
import {
	baselineCacheKey,
	compareVersions,
	createBaseline,
	type FileHashes,
	releaseBaseline,
	renderableOptions,
	renderRelease,
	renderTarget,
} from "./baseline.ts";

const minimalConfig: ProjectConfig = {
	version: "0.1.1",
	name: "app",
	orm: "none",
	database: "none",
	auth: "none",
	authMethods: [],
	addons: [],
	packageManager: "pnpm",
};

const project = (config: Partial<ProjectConfig> = {}): Project => ({
	root: "/nowhere",
	config: { ...minimalConfig, ...config },
	has: () => false,
});

describe("createBaseline", () => {
	it("uses the recorded hash first", async () => {
		const releaseBaselineFn = vi.fn();
		const baseline = createBaseline(
			project({ generated: { cli: "0.1.1", files: { "src/core/a.ts": hashContent("same\n") } } }),
			{
				releasedVersions: async () => ["0.1.1"],
				releaseBaseline: releaseBaselineFn,
				cliVersion: "0.1.3",
			},
		);
		expect(await baseline.isUnchanged("src/core/a.ts", "same\n")).toBe(true);
		expect(releaseBaselineFn).not.toHaveBeenCalled();
	});

	it("falls back to released templates", async () => {
		const baseline = createBaseline(project(), {
			releasedVersions: async () => ["0.1.0", "0.1.1", "0.1.2", "0.1.3"],
			releaseBaseline: async (version): Promise<FileHashes> =>
				version === "0.1.2" ? { "src/core/a.ts": hashContent("released\n") } : {},
			cliVersion: "0.1.3",
		});
		expect(await baseline.isUnchanged("src/core/a.ts", "released\n")).toBe(true);
	});

	it("only considers releases from the app's version up to the CLI's", async () => {
		const seen: string[] = [];
		const baseline = createBaseline(project({ version: "0.1.1" }), {
			releasedVersions: async () => ["0.1.0", "0.1.1", "0.1.2", "0.1.3", "0.2.0"],
			releaseBaseline: async (version) => {
				seen.push(version);
				return {};
			},
			cliVersion: "0.1.3",
		});
		await baseline.isUnchanged("src/core/a.ts", "x");
		expect(seen.sort()).toEqual(["0.1.1", "0.1.2", "0.1.3"]);
	});

	it("reports a changed file", async () => {
		const baseline = createBaseline(project(), {
			releasedVersions: async () => ["0.1.1"],
			releaseBaseline: async () => ({ "src/core/a.ts": hashContent("released\n") }),
			cliVersion: "0.1.3",
		});
		expect(await baseline.isUnchanged("src/core/a.ts", "edited\n")).toBe(false);
	});
});

describe("baseline cache and render target", () => {
	it("renders into a folder named after the app", () => {
		expect(renderTarget("/tmp/x", { ...minimalConfig, name: "game-api" })).toBe("/tmp/x/game-api");
	});

	it("keys the cache on the app name", () => {
		expect(baselineCacheKey("0.1.3", { ...minimalConfig, name: "a" })).not.toBe(
			baselineCacheKey("0.1.3", { ...minimalConfig, name: "b" }),
		);
	});

	it("keys the cache on the Biome version and config", () => {
		const key = (biomeVersion: string, config = "{}") =>
			baselineCacheKey("0.1.3", minimalConfig, { config, version: biomeVersion });
		expect(key("2.5.15")).not.toBe(key("2.5.16"));
		expect(key("2.5.15", "{}")).not.toBe(key("2.5.15", '{"x":1}'));
		expect(key("2.5.15")).not.toBe(baselineCacheKey("0.1.3", minimalConfig));
	});
});

describe("releaseBaseline", () => {
	it.runIf(process.env.TATARA_NETWORK_TESTS)(
		"treats a reformatted template file as unchanged",
		async () => {
			// an app whose Biome settings differ from the templates' (spaces, width 60)
			const app = mkdtempSync(join(tmpdir(), "tatara-fmt-app-"));
			symlinkSync(join(import.meta.dirname, "../../../../node_modules"), join(app, "node_modules"));
			writeFileSync(
				join(app, "biome.json"),
				JSON.stringify({ formatter: { indentStyle: "space", lineWidth: 60 } }),
			);
			const rendered = await renderRelease("0.1.3", minimalConfig);
			const file = "src/core/http/app.ts";
			const copy = mkdtempSync(join(tmpdir(), "tatara-fmt-copy-"));
			cpSync(join(app, "biome.json"), join(copy, "biome.json"));
			cpSync(join(rendered, file), join(copy, "app.ts"));
			execFileSync(join(app, "node_modules/.bin/biome"), ["check", "--write", "app.ts"], {
				cwd: copy,
			});
			const formattedByApp = hashContent(readFileSync(join(copy, "app.ts"), "utf8"));

			const baseline = await releaseBaseline("0.1.3", minimalConfig, { formatWith: app });
			expect(baseline[file]).toBe(formattedByApp);
		},
		180_000,
	);
});

describe("compareVersions", () => {
	it("orders releases and prereleases like semver", () => {
		const sorted = [
			"0.24.0",
			"0.24.0-beta.2",
			"0.9.1",
			"0.24.0-alpha",
			"0.24.0-beta.11",
			"0.24.0-alpha.1",
			"0.10.0",
		].sort(compareVersions);
		expect(sorted).toEqual([
			"0.9.1",
			"0.10.0",
			"0.24.0-alpha",
			"0.24.0-alpha.1",
			"0.24.0-beta.2",
			"0.24.0-beta.11",
			"0.24.0",
		]);
	});

	it("never returns NaN", () => {
		expect(compareVersions("0.0.0-stage", "0.21.0")).toBeLessThan(0);
		expect(compareVersions("0.25.0-next.0", "0.24.0")).toBeGreaterThan(0);
		expect(compareVersions("1.0.0+build.5", "1.0.0")).toBe(0);
	});
});

describe("createBaseline without the network", () => {
	it("tries the release the app was generated with first, and stops when it matches", async () => {
		const seen: string[] = [];
		const listed = vi.fn(async () => ["0.1.1", "0.1.2", "0.1.3"]);
		const baseline = createBaseline(
			project({ version: "0.1.2", generated: { cli: "0.1.2", files: {} } }),
			{
				releasedVersions: listed,
				releaseBaseline: async (version) => {
					seen.push(version);
					return { "src/core/a.ts": hashContent("x\n") };
				},
				cliVersion: "0.1.3",
			},
		);
		expect(await baseline.isUnchanged("src/core/a.ts", "x\n")).toBe(true);
		expect(seen).toEqual(["0.1.2"]);
		expect(listed).toHaveBeenCalledTimes(1);
	});

	it("never renders a version from tatara.json that the registry does not list", async () => {
		const seen: string[] = [];
		for (const crafted of ["github:evil/repo", "file:../../x", "npm:other@1.0.0", "0.1.9"]) {
			const baseline = createBaseline(
				project({ version: crafted, generated: { cli: crafted, files: {} } }),
				{
					releasedVersions: async () => ["0.1.1", "0.1.2"],
					releaseBaseline: async (version) => {
						seen.push(version);
						return {};
					},
					cliVersion: "0.1.2",
				},
			);
			await baseline.isUnchanged("src/core/a.ts", "x");
		}
		expect(seen.filter((v) => !["0.1.1", "0.1.2"].includes(v))).toEqual([]);
	});

	it("refuses to render anything but a release number", async () => {
		for (const crafted of ["github:evil/repo", "0.1.0 && rm -rf ~", "../x", "latest"]) {
			await expect(renderRelease(crafted, minimalConfig)).rejects.toThrow(/refusing/);
			await expect(
				releaseBaseline(crafted, minimalConfig, {
					render: async () => {
						throw new Error("rendered");
					},
				}),
			).rejects.toThrow(/refusing/);
		}
	});

	it("renders at most a few releases at once", async () => {
		let active = 0;
		let peak = 0;
		const versions = Array.from({ length: 12 }, (_, i) => `0.${i + 1}.0`);
		const baseline = createBaseline(project({ version: "0.1.0" }), {
			releasedVersions: async () => versions,
			releaseBaseline: async () => {
				active++;
				peak = Math.max(peak, active);
				await new Promise((r) => setTimeout(r, 5));
				active--;
				return {};
			},
			cliVersion: "0.12.0",
		});
		expect(await baseline.isUnchanged("src/core/a.ts", "x")).toBe(false);
		expect(peak).toBeGreaterThan(1);
		expect(peak).toBeLessThanOrEqual(4);
	});

	it("treats every file as changed when offline, and says why instead of throwing", async () => {
		const baseline = createBaseline(project({ generated: { cli: "0.1.1", files: {} } }), {
			releasedVersions: async () => {
				throw new Error("fetch failed");
			},
			releaseBaseline: async () => {
				throw new Error("not reached");
			},
			cliVersion: "0.1.3",
		});
		expect(await baseline.isUnchanged("src/core/a.ts", "x")).toBe(false);
		expect((baseline.problems?.() ?? []).join("\n")).toContain("fetch failed");
	});

	it("treats files as changed when a release can't be rendered, and says which", async () => {
		const baseline = createBaseline(project({ generated: { cli: "0.1.1", files: {} } }), {
			releasedVersions: async () => ["0.1.1"],
			releaseBaseline: async () => {
				throw new Error("npx: network unreachable");
			},
			cliVersion: "0.1.3",
		});
		expect(await baseline.isUnchanged("src/core/a.ts", "x")).toBe(false);
		const problems = (baseline.problems?.() ?? []).join("\n");
		expect(problems).toContain("0.1.1");
		expect(problems).toContain("network unreachable");
	});

	it("matches a CRLF checkout of a generated file", async () => {
		const baseline = createBaseline(
			project({ generated: { cli: "0.1.1", files: { "src/core/a.ts": hashContent("a\nb\n") } } }),
			{ releasedVersions: async () => [], releaseBaseline: async () => ({}), cliVersion: "0.1.1" },
		);
		expect(await baseline.isUnchanged("src/core/a.ts", "a\r\nb\r\n")).toBe(true);
	});

	it("renders options no release accepts with the nearest valid set, and names what it couldn't compare", async () => {
		const orgsOnly = project({
			orm: "drizzle",
			database: "postgres",
			auth: "better-auth",
			authMethods: ["orgs"],
			generated: { cli: "0.1.1", files: {} },
		});
		const rendered: string[][] = [];
		const baseline = createBaseline(orgsOnly, {
			releasedVersions: async () => ["0.1.1"],
			releaseBaseline: async (_version, config) => {
				rendered.push(config.authMethods);
				return {
					"src/core/a.ts": hashContent("a\n"),
					"src/modules/users/services/auth.ts": hashContent("password\n"),
				};
			},
			differingPaths: async () => new Set(["src/modules/users/services/auth.ts"]),
			cliVersion: "0.1.3",
		});
		expect(await baseline.isUnchanged("src/core/a.ts", "a\n")).toBe(true);
		// the old path of a moved file counts as the file it became
		expect(await baseline.isUnchanged("src/core/auth/auth.ts", "password\n")).toBe(false);
		expect(await baseline.isUnchanged("src/modules/users/services/auth.ts", "password\n")).toBe(
			false,
		);
		expect(rendered).toEqual([["password", "orgs"]]);
		const problems = (baseline.problems?.() ?? []).join("\n");
		expect(problems).toContain("better-auth needs at least one sign-in method");
		expect(problems).toContain('auth method "password" added');
		expect(problems).toContain(
			"not compared: src/core/auth/auth.ts, src/modules/users/services/auth.ts.",
		);
	});

	it("lists the files it could not compare when a release can't be rendered", async () => {
		const baseline = createBaseline(project({ generated: { cli: "0.1.1", files: {} } }), {
			releasedVersions: async () => ["0.1.1"],
			releaseBaseline: async () => {
				throw new Error("npx: network unreachable");
			},
			cliVersion: "0.1.3",
		});
		await baseline.isUnchanged("src/core/b.ts", "x");
		await baseline.isUnchanged("src/core/a.ts", "x");
		expect((baseline.problems?.() ?? []).join("\n")).toContain(
			"not compared: src/core/a.ts, src/core/b.ts.",
		);
	});
});

describe("renderableOptions", () => {
	const base: ProjectConfig = {
		...minimalConfig,
		orm: "drizzle",
		database: "postgres",
		auth: "better-auth",
		authMethods: ["password"],
	};

	it("leaves valid options alone", () => {
		expect(renderableOptions(base)).toBeUndefined();
	});

	it("adds a sign-in method to better-auth with only orgs", () => {
		expect(renderableOptions({ ...base, authMethods: ["orgs"] })?.config.authMethods).toEqual([
			"password",
			"orgs",
		]);
	});

	it("gives up on options it has no fix for", () => {
		expect(renderableOptions({ ...base, orm: "none" })).toBeUndefined();
	});
});
