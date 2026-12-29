import { type CommandDefinition, defineCommand } from "@tatara/core";
import { z } from "zod";
import type { McpTool } from "./define.ts";

/** mcp:tools; wired into the app by `tatara sync`. */
export function mcpCommands(options: {
	mcpTools: readonly McpTool[];
	print?(line: string): void;
}): CommandDefinition[] {
	const print = options.print ?? ((line) => process.stdout.write(`${line}\n`));
	return [
		defineCommand({
			name: "mcp:tools",
			description: "List what connected AI products can do, and the permission each tool needs",
			args: z.object({}),
			async run() {
				const width = Math.max(0, ...options.mcpTools.map((tool) => tool.name.length));
				for (const { name, effect, permission, feature } of options.mcpTools) {
					const needs = `${permission ?? "any signed-in person"}${feature ? ` (plan: ${feature})` : ""}`;
					print(`${name.padEnd(width)}  ${effect.padEnd(11)}  ${needs}`);
				}
			},
		}),
	] as CommandDefinition[];
}
