/** The same tools for an assistant built into the app, with the same checks, limits and records. */
import { randomUUID } from "node:crypto";
import type { AITool } from "@tatara/ai";
import type { Principal } from "@tatara/auth";
import type { ToolRunner } from "./run.ts";

/** What `principal` may use, for `runTools`. A refused or failed call throws its safe message. */
export async function toAITools(runner: ToolRunner, principal: Principal): Promise<AITool[]> {
	return (await runner.available(principal)).map((tool) => ({
		name: tool.name,
		description: tool.description,
		parameters: tool.input,
		// the runner stops the tool itself, and says so in words the model can use
		timeoutMs: (tool.timeoutMs ?? 30_000) + 1_000,
		async execute(input, { signal }) {
			const call = { principal, clientId: null, callId: randomUUID(), signal };
			const result = await runner.run(tool.name, input, call);
			if (!result.ok) throw new Error(result.text);
			return result.data;
		},
	}));
}
