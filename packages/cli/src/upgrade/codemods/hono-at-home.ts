import { withAllowedBuilds } from "../../commands/add.ts";
import { versionOf } from "../../paths.ts";
import type { Codemod } from "../codemods.ts";

const FILES = [
	"src/apps/http.ts",
	"src/apps/api/app.ts",
	"src/apps/admin/app.ts",
	"src/core/config/env.ts",
	"src/core/logging/logger.ts",
	"AGENTS.md",
];

/** Hono CLI works on the app as Hono's docs show, and routes mount with plain `app.route()`. */
export const honoAtHome: Codemod = {
	version: "0.26.0",
	id: "hono-at-home",
	description:
		"Hono CLI wiring (@hono/cli, default-exported apps, .env loading) and app.route() mounting",
	async run(ctx) {
		const customised: string[] = [];
		for (const path of FILES) {
			const text = await ctx.read(path).catch(() => undefined);
			if (text === undefined) continue;
			if (await ctx.baseline.isUnchanged(path, text)) await ctx.regenerate(path);
			else customised.push(path);
		}
		await ctx.addDependency("@hono/cli", versionOf("@hono/cli"), { dev: true });
		// pnpm refuses to install while esbuild's install script (pulled in by @hono/cli) is undecided
		const workspace = await ctx.read("pnpm-workspace.yaml").catch(() => undefined);
		if (workspace !== undefined) {
			const next = withAllowedBuilds(workspace, '  "esbuild": true');
			if (next !== workspace) await ctx.write("pnpm-workspace.yaml", next);
		}
		if (customised.length > 0)
			ctx.report.notes.push(
				`Compare ${customised.join(", ")} with a newly generated app: src/apps/<app>/app.ts ends with \`export default app;\`; src/core/config/env.ts loads .env when NODE_ENV is unset (\`if (!process.env.NODE_ENV && existsSync(".env")) process.loadEnvFile(".env");\`); src/core/logging/logger.ts passes \`prettyStream: true\` to loggerOptions and \`await loggerDestination(env.NODE_ENV)\` to pino; src/apps/http.ts imports \`mountRoutes\` from #generated/routes and calls \`mountRoutes(app, name, API_PREFIX)\`; AGENTS.md has a "Hono CLI" section.`,
			);
	},
};
