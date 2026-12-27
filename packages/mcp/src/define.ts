import type { Principal } from "@tatara/auth";
import type { z } from "zod";

export interface McpContext<I> {
	input: I;
	/** The person the AI product acts for, limited to what they gave it */
	principal: Principal;
	/** Aborted when the tool passes its timeout or the caller gives up */
	signal: AbortSignal;
	/** Tells the caller how far the work is; dropped when the caller didn't ask */
	progress(message: string): void;
	/** Unique per call */
	callId: string;
	/**
	 * The same for the same person, app and input for up to 10 minutes. AI products repeat a call whose
	 * answer they lost: store it with a unique index to make a repeat harmless.
	 */
	repeatKey: string;
	/** `repeatKey` of the 10 minutes before: look for it first, as a repeat can come just after a change */
	previousRepeatKey: string;
}

/** Something an AI product can do in the app, as the person who connected it. */
export interface McpTool<I = unknown, O = unknown> {
	/** Lowercase letters, digits and underscores; the AI product calls the tool by it */
	name: string;
	/** For people, in the AI product's list of tools */
	title: string;
	/** For the model: what the tool does and when to use it */
	description: string;
	input: z.ZodType<I>;
	/** Checked before anything leaves the app, so a tool can't answer with more than it says */
	output: z.ZodType<O>;
	/** What the person must hold, e.g. "note:create"; null lets any signed-in person use it */
	permission: string | null;
	/** A plan feature the organisation needs */
	feature?: string;
	/** "destructive" deletes or overwrites; AI products ask the person first */
	effect: "read" | "write" | "destructive";
	/** Default 30 seconds */
	timeoutMs?: number;
	/** The answer as the model reads it. Default: JSON */
	text?(output: O): string;
	execute(context: McpContext<I>): O | Promise<O>;
}

/** Types `execute` from the schemas. */
export function defineMcpTool<I, O>(tool: McpTool<I, O>): McpTool {
	return tool as unknown as McpTool;
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** Throws when a tool can't be offered safely. */
export function checkTools(tools: readonly McpTool[]): Map<string, McpTool> {
	const byName = new Map<string, McpTool>();
	for (const tool of tools) {
		if (!NAME.test(tool.name)) {
			throw new Error(
				`@tatara/mcp: the tool name "${tool.name}" must be 1 to 64 lowercase letters, digits and underscores, starting with a letter`,
			);
		}
		if (byName.has(tool.name)) {
			throw new Error(`@tatara/mcp: two tools are called "${tool.name}"`);
		}
		if (tool.permission === undefined) {
			throw new Error(
				`@tatara/mcp: "${tool.name}" needs a permission; write null to let any signed-in person use it`,
			);
		}
		// `can` answers for the permission alone; a scope is the service's to check
		if (tool.permission !== null && tool.permission.split(":").length > 2) {
			throw new Error(
				`@tatara/mcp: "${tool.name}" needs a permission without a scope, not "${tool.permission}"; check the scope in its service`,
			);
		}
		byName.set(tool.name, tool);
	}
	return byName;
}
