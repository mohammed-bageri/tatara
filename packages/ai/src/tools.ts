import type { AIResponse, GenerateOptions } from "./client.ts";
import { type AISchema, toJsonSchema, validate } from "./schema.ts";
import type { AIMessage, AIToolCall, AIToolChoice, AIToolSpec, AIUsage } from "./types.ts";

export interface AIToolContext {
	toolCallId: string;
	/** Aborted when the call's signal is, or when the tool passes its timeout */
	signal: AbortSignal;
}

/** A tool the model may call. `parameters` is a zod schema (or a Standard Schema with JSON Schema). */
export interface AITool<A = unknown, R = unknown> {
	name: string;
	description?: string;
	parameters: AISchema<A>;
	/** Sent to the model instead of the schema's own JSON Schema */
	jsonSchema?: Record<string, unknown>;
	/** Runs the tool in `runTools`; its result goes back to the model as JSON */
	execute?(args: A, context: AIToolContext): R | Promise<R>;
	/** Over `runTools`'s `toolTimeoutMs` */
	timeoutMs?: number;
}

/** Types `execute`'s arguments from the schema. */
export function defineTool<A, R>(tool: AITool<A, R>): AITool<A, R> {
	return tool;
}

/** The tool as a provider sees it. */
export function toolSpec(tool: AITool): AIToolSpec {
	const parameters = tool.jsonSchema ?? toJsonSchema(tool.parameters);
	if (!parameters) {
		throw new Error(
			`@tatara/ai: tool "${tool.name}" needs a zod 4 schema or a jsonSchema for its parameters`,
		);
	}
	return {
		name: tool.name,
		...(tool.description === undefined ? {} : { description: tool.description }),
		parameters,
	};
}

export interface RunToolsOptions<N extends string = string>
	extends Omit<GenerateOptions<N>, "tools" | "toolChoice"> {
	tools: readonly AITool[];
	/** Model calls in all, the last one with tools off so it must answer. Default 5. */
	maxSteps?: number;
	/** Per tool run, unless the tool sets `timeoutMs`. Default 30s. */
	toolTimeoutMs?: number;
	/** Called as things happen, to show progress. It can't stop the run: its errors are dropped. */
	onEvent?(event: AIToolEvent): unknown;
}

export type AIToolEvent =
	/** What the model said in this step, before its tool calls */
	| { type: "text"; step: number; text: string }
	| { type: "tool-start"; step: number; call: AIToolCall }
	| { type: "tool-end"; step: number; result: AIToolResult };

export interface AIToolResult {
	call: AIToolCall;
	/** What went back to the model */
	content: string;
	/** Set when the tool was unknown, got invalid arguments, threw or timed out */
	error?: string;
}

export interface AIToolStep {
	toolCalls: AIToolCall[];
	results: AIToolResult[];
}

export interface RunToolsResult<N extends string = string> extends AIResponse<N> {
	/** One per round of tool calls */
	steps: AIToolStep[];
	/** The whole exchange after the prompt, to continue the conversation */
	messages: AIMessage[];
	/** Summed over every model call */
	usage?: AIUsage;
	/** Summed over every model call; null when none was priced */
	costUsd: number | null;
}

const RUN_KEYS = ["tools", "maxSteps", "toolTimeoutMs", "messages", "onEvent"] as const;

function addUsage(total: AIUsage | undefined, usage: AIUsage | undefined): AIUsage | undefined {
	if (!usage) return total;
	if (!total) return { ...usage };
	const thoughtTokens =
		total.thoughtTokens === undefined && usage.thoughtTokens === undefined
			? undefined
			: (total.thoughtTokens ?? 0) + (usage.thoughtTokens ?? 0);
	return {
		promptTokens: total.promptTokens + usage.promptTokens,
		completionTokens: total.completionTokens + usage.completionTokens,
		totalTokens: total.totalTokens + usage.totalTokens,
		...(thoughtTokens === undefined ? {} : { thoughtTokens }),
	};
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function execute(
	tool: AITool | undefined,
	call: AIToolCall,
	timeoutMs: number,
	signal: AbortSignal | undefined,
): Promise<AIToolResult> {
	const failed = (error: string): AIToolResult => ({
		call,
		error,
		content: JSON.stringify({ error }),
	});
	if (!tool?.execute) return failed(`unknown tool "${call.name}"`);
	let args: unknown;
	try {
		args = await validate(tool.parameters, call.arguments);
	} catch (error) {
		return failed(`invalid arguments: ${messageOf(error)}`);
	}
	const controller = new AbortController();
	const toolSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
	let timer: NodeJS.Timeout | undefined;
	const timedOut = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), timeoutMs);
	});
	try {
		const result = await Promise.race([
			Promise.resolve(tool.execute(args, { toolCallId: call.id, signal: toolSignal })),
			timedOut,
		]);
		if (result === "timeout") {
			controller.abort(new Error(`tool timed out after ${timeoutMs} ms`));
			return failed(`timed out after ${timeoutMs} ms`);
		}
		return { call, content: typeof result === "string" ? result : JSON.stringify(result ?? null) };
	} catch (error) {
		if (signal?.aborted) throw signal.reason;
		return failed(messageOf(error));
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The tool loop: ask, run the tools the model calls (in parallel, each bounded by its timeout),
 * hand back the results, repeat. Tool failures go back to the model as `{ "error": ... }`.
 */
export async function runToolLoop<N extends string>(
	generateWith: (messages: AIMessage[], options: GenerateOptions<N>) => Promise<AIResponse<N>>,
	options: RunToolsOptions<N>,
): Promise<RunToolsResult<N>> {
	const maxSteps = options.maxSteps ?? 5;
	if (maxSteps < 1) throw new Error("@tatara/ai: maxSteps must be at least 1");
	const toolTimeoutMs = options.toolTimeoutMs ?? 30_000;
	const base: GenerateOptions<N> = { ...options };
	for (const key of RUN_KEYS) delete (base as Record<string, unknown>)[key];
	const byName = new Map(options.tools.map((t) => [t.name, t]));
	const generate = (messages: AIMessage[], extra: { toolChoice?: AIToolChoice }) =>
		generateWith(messages, { ...base, ...extra, tools: options.tools });

	const emit = (event: AIToolEvent) => {
		try {
			const pending = options.onEvent?.(event);
			if (pending instanceof Promise) pending.catch(() => {});
		} catch {}
	};

	const messages: AIMessage[] = [...(options.messages ?? [])];
	const steps: AIToolStep[] = [];
	let usage: AIUsage | undefined;
	let costUsd: number | null = null;
	for (let step = 1; ; step++) {
		const last = step === maxSteps;
		const reply = await generate([...messages], last ? { toolChoice: "none" } : {});
		usage = addUsage(usage, reply.usage);
		if (reply.costUsd !== null) costUsd = Math.round(((costUsd ?? 0) + reply.costUsd) * 1e6) / 1e6;
		if (reply.text) emit({ type: "text", step, text: reply.text });
		const calls = reply.toolCalls ?? [];
		if (calls.length === 0 || last) {
			if (reply.text) messages.push({ role: "assistant", content: reply.text });
			return { ...reply, steps, messages, ...(usage ? { usage } : {}), costUsd };
		}
		messages.push({
			role: "assistant",
			content: reply.text,
			toolCalls: calls,
			...(reply.providerData === undefined ? {} : { providerData: reply.providerData }),
		});
		const results = await Promise.all(
			calls.map(async (call) => {
				emit({ type: "tool-start", step, call });
				const tool = byName.get(call.name);
				const timeoutMs = tool?.timeoutMs ?? toolTimeoutMs;
				const result = await execute(tool, call, timeoutMs, options.signal);
				emit({ type: "tool-end", step, result });
				return result;
			}),
		);
		if (options.signal?.aborted) throw options.signal.reason;
		for (const r of results) {
			messages.push({ role: "tool", toolCallId: r.call.id, name: r.call.name, content: r.content });
		}
		steps.push({ toolCalls: calls, results });
	}
}
