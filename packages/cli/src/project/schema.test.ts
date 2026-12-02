import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ADDONS } from "../commands/new.ts";
import { renderApp } from "../engine/generate.ts";
import { cliVersion, PACKAGE_ROOT } from "../paths.ts";
import { isTataraSchemaUrl, type ProjectConfig, type RegistryKind, schemaUrl } from "./config.ts";

const schemaFile = join(PACKAGE_ROOT, "schema.json");
const schema = JSON.parse(readFileSync(schemaFile, "utf8")) as {
	properties: Record<string, unknown> & {
		registries: { items: { properties: Record<string, unknown>; additionalProperties: boolean } };
	};
	additionalProperties: boolean;
};

// Required<> makes a new ProjectConfig field a compile error here until it's listed
const every: Required<ProjectConfig> = {
	$schema: "",
	version: "0.0.0",
	name: "app",
	orm: "none",
	database: "none",
	auth: "none",
	authMethods: [],
	addons: [],
	packageManager: "pnpm",
	generated: { cli: "0.0.0", files: {} },
	ejected: {},
	paths: {},
	registries: [],
};

it("the schema allows every tatara.json field", () => {
	expect(schema.additionalProperties).toBe(false);
	expect(Object.keys(every).filter((key) => !(key in schema.properties))).toEqual([]);
});

const registry: Required<RegistryKind> = {
	name: "subjects",
	glob: "src/modules/*/approval-subjects/*.ts",
	export: "subject",
	each: "item",
	type: { import: "#modules/approvals/subjects", name: "ApprovalSubject" },
	shape: "list",
	unique: "subjectType",
};

it("the schema allows every registries field", () => {
	const items = schema.properties.registries.items;
	expect(items.additionalProperties).toBe(false);
	expect(Object.keys(registry).filter((key) => !(key in items.properties))).toEqual([]);
});

it("is published with @tatara/cli, at the path generated apps point to", async () => {
	const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as {
		files: string[];
	};
	expect(pkg.files).toContain("schema.json");
	const files = await renderApp({
		name: "app",
		orm: "none",
		database: "none",
		auth: "none",
		authMethods: [],
		addons: [],
		packageManager: "pnpm",
	});
	const url = (JSON.parse(files.get("tatara.json") ?? "{}") as ProjectConfig).$schema;
	expect(url).toBe(`https://unpkg.com/@tatara/cli@${cliVersion()}/schema.json`);
	expect(url?.endsWith("/schema.json")).toBe(true);
	expect(isTataraSchemaUrl(url)).toBe(true);
});

it("keeps schema/tatara.json identical, for apps still pointing at it on GitHub", () => {
	expect(readFileSync(join(PACKAGE_ROOT, "../../schema/tatara.json"), "utf8")).toBe(
		readFileSync(schemaFile, "utf8"),
	);
});

it("recognises only URLs tatara wrote", () => {
	expect(isTataraSchemaUrl(schemaUrl("0.21.0"))).toBe(true);
	expect(
		isTataraSchemaUrl(
			"https://raw.githubusercontent.com/mohammed-bageri/tatara/main/schema/tatara.json",
		),
	).toBe(true);
	expect(isTataraSchemaUrl("https://example.com/schema.json")).toBe(false);
	expect(isTataraSchemaUrl(undefined)).toBe(false);
});

it("allows exactly the addons `tatara new` offers", () => {
	const addons = schema.properties.addons as { items: { enum: string[] } };
	expect([...addons.items.enum].sort()).toEqual([...ADDONS].sort());
});
