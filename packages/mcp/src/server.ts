/** The MCP server for one person: what they may use, run through the tool runner. */
import { randomUUID } from "node:crypto";
import { type CallToolResult, Server, type Tool } from "@modelcontextprotocol/server";
import type { Principal } from "@tatara/auth";
import { z } from "zod";
import type { McpTool } from "./define.ts";
import type { ToolRunner } from "./run.ts";

export interface McpServerOptions {
	runner: ToolRunner;
	/** The app's name, as AI products show it */
	name: string;
	version: string;
	/** Tells the model what the app is and how its tools fit together */
	instructions?: string;
}

interface Described {
	tool: Tool;
	/** An answer that isn't an object is sent as `{ result }`, as the protocol wants an object */
	wrap: boolean;
}

function describe(tool: McpTool): Described {
	const { $schema: _, ...input } = z.toJSONSchema(tool.input, { io: "input" });
	// what isn't JSON (a date) is sent as JSON text, so its type is left open
	const { $schema: __, ...output } = z.toJSONSchema(tool.output, { unrepresentable: "any" });
	if (input.type !== "object") {
		throw new Error(`@tatara/mcp: the input of "${tool.name}" must be a z.object`);
	}
	const wrap = output.type !== "object";
	return {
		wrap,
		tool: {
			name: tool.name,
			title: tool.title,
			description: tool.description,
			inputSchema: input as Tool["inputSchema"],
			outputSchema: (wrap
				? { type: "object", properties: { result: output }, required: ["result"] }
				: output) as Tool["outputSchema"],
			annotations: {
				title: tool.title,
				readOnlyHint: tool.effect === "read",
				...(tool.effect === "read" ? {} : { destructiveHint: tool.effect === "destructive" }),
			},
		},
	};
}

/** Checks every tool once and returns a function that makes a server for each request. */
export function serverFactory({ runner, name, version, instructions }: McpServerOptions) {
	const described = new Map(runner.tools.map((tool) => [tool.name, describe(tool)]));

	return (principal: Principal, clientId: string): Server => {
		const server = new Server({ name, version }, { capabilities: { tools: {} }, instructions });
		server.setRequestHandler("tools/list", async () => ({
			tools: (await runner.available(principal)).flatMap((t) => described.get(t.name)?.tool ?? []),
		}));
		server.setRequestHandler("tools/call", async ({ params }, ctx): Promise<CallToolResult> => {
			const { progressToken } = params._meta ?? {};
			let progress = 0;
			const result = await runner.run(params.name, params.arguments, {
				principal,
				clientId,
				callId: randomUUID(),
				signal: ctx.mcpReq.signal,
				progress(message) {
					if (progressToken === undefined) return;
					progress += 1;
					ctx.mcpReq
						.notify({
							method: "notifications/progress",
							params: { progressToken, progress, message },
						})
						.catch(() => {});
				},
			});
			const content = [{ type: "text" as const, text: result.text }];
			if (!result.ok) return { content, isError: true };
			const data = JSON.parse(JSON.stringify(result.data ?? null));
			return {
				content,
				structuredContent: described.get(params.name)?.wrap ? { result: data } : data,
			};
		});
		return server;
	};
}
