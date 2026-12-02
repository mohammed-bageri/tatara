import { cliVersion } from "../../paths.ts";
import { isTataraSchemaUrl, schemaUrl } from "../../project/config.ts";
import type { Codemod } from "../codemods.ts";
import type { UpgradeContext } from "../context.ts";

/** Points tatara.json's `$schema` at `version`'s published schema, if it is one tatara wrote. */
export async function pinSchemaUrl(ctx: UpgradeContext, version: string): Promise<void> {
	const text = await ctx.read("tatara.json");
	const current = (JSON.parse(text) as { $schema?: string }).$schema;
	const next = schemaUrl(version);
	if (current === next || !isTataraSchemaUrl(current)) return;
	await ctx.write("tatara.json", text.replace(JSON.stringify(current), JSON.stringify(next)));
}

/** Older apps point `$schema` at GitHub or at an unpkg path that was never published. */
export const schemaUrlCodemod: Codemod = {
	version: "0.24.1",
	id: "schema-url",
	description: "tatara.json's $schema points at the schema published with @tatara/cli",
	async run(ctx) {
		await pinSchemaUrl(ctx, cliVersion());
	},
};
