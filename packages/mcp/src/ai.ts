/** The same tools for an assistant built into the app, with the same checks, limits and records. */
import { randomUUID } from "node:crypto";
import type { AITool } from "@tatara/ai";
import type { Principal } from "@tatara/auth";
import { z } from "zod";
import type { McpTool } from "./define.ts";
import type { ToolRunner } from "./run.ts";

export interface AIToolsOptions {
	/**
	 * Asks the person before a destructive tool runs. Without it those tools are left out: text the
	 * model reads (a file, a note) could otherwise talk it into deleting something.
	 */
	confirm?(tool: McpTool, input: unknown): Promise<boolean>;
}

/** What `principal` may use, for `runTools`. A refused or failed call throws its safe message. */
export async function toAITools(
	runner: ToolRunner,
	principal: Principal,
	{ confirm }: AIToolsOptions = {},
): Promise<AITool[]> {
	const offered = (await runner.available(principal)).filter(
		(tool) => tool.effect !== "destructive" || confirm,
	);
	return offered.map((tool) => ({
		name: tool.name,
		description: tool.description,
		// the runner checks the input itself; checking twice breaks a schema that transforms it
		parameters: z.unknown(),
		jsonSchema: z.toJSONSchema(tool.input, { io: "input" }) as Record<string, unknown>,
		// the runner stops the tool itself, and says so in words the model can use; a person answering
		// takes longer
		timeoutMs: (tool.timeoutMs ?? 30_000) + (tool.effect === "destructive" ? 300_000 : 1_000),
		async execute(input, { signal }) {
			if (tool.effect === "destructive" && !(await confirm?.(tool, input))) {
				throw new Error("The person said no. Don't try this again unless they ask.");
			}
			const call = { principal, clientId: null, callId: randomUUID(), signal };
			const result = await runner.run(tool.name, input, call);
			if (!result.ok) throw new Error(result.text);
			return result.data;
		},
	}));
}
