/** The one way to run a tool: every check, limit and record is here, whoever calls. */
import { createHash } from "node:crypto";
import type { Principal } from "@tatara/auth";
import type { CoreLogger } from "@tatara/core";
import { AppError, type RateLimitCounter } from "@tatara/http";
import { checkTools, type McpTool } from "./define.ts";

export type McpResult =
	{ ok: true; data: unknown; text: string } | { ok: false; code: string; text: string };

/** One write that ran, for the audit log. */
export interface McpWrite {
	tool: string;
	effect: "write" | "destructive";
	principal: Principal;
	/** The AI product; null for the app's own assistant */
	clientId: string | null;
	callId: string;
	ok: boolean;
	code?: string;
}

export interface ToolRunnerOptions {
	tools: readonly McpTool[];
	can(principal: Principal, permission: string): Promise<boolean>;
	/** Without it, tools with a `feature` are closed. `orgId` is null in apps without organisations */
	hasFeature?(orgId: string | null, feature: string): Promise<boolean>;
	/** Share one between processes; the default counts in this one only */
	counter?: RateLimitCounter;
	limits?: {
		/** Calls per window. Defaults: 60 per person and 600 per organisation, each minute */
		perPerson?: number;
		perOrg?: number;
		windowMs?: number;
		/** Defaults: 1 MB in, 200 KB out */
		inputBytes?: number;
		outputBytes?: number;
	};
	onWrite?(write: McpWrite): Promise<void>;
	logger: CoreLogger;
}

export interface McpCall {
	principal: Principal;
	clientId: string | null;
	callId: string;
	signal?: AbortSignal;
	progress?(message: string): void;
	/** Asked before a destructive tool runs, with the checked input it will run with */
	confirm?(tool: McpTool, input: unknown): Promise<boolean>;
}

export interface ToolRunner {
	readonly tools: readonly McpTool[];
	/** The tools this person may use now */
	available(principal: Principal): Promise<McpTool[]>;
	run(name: string, input: unknown, call: McpCall): Promise<McpResult>;
}

const REPEAT_WINDOW_MS = 10 * 60_000;

function memoryCounter(): RateLimitCounter {
	const windows = new Map<string, { count: number; until: number }>();
	return {
		async increment(key, { ttlMs }) {
			const now = Date.now();
			if (windows.size > 10_000) {
				for (const [k, w] of windows) if (w.until <= now) windows.delete(k);
			}
			let window = windows.get(key);
			if (!window || window.until <= now) {
				window = { count: 0, until: now + ttlMs };
				windows.set(key, window);
			}
			return ++window.count;
		},
	};
}

/** The same text for the same value, whatever the order of its keys. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
			: v,
	);
}

export function repeatKeysFor(call: McpCall, tool: string, input: unknown, now = Date.now()) {
	const { userId, orgId } = call.principal;
	const window = Math.floor(now / REPEAT_WINDOW_MS);
	const keyIn = (w: number) =>
		createHash("sha256")
			.update(canonical([call.clientId, userId, orgId, tool, w, input]))
			.digest("base64url");
	return { repeatKey: keyIn(window), previousRepeatKey: keyIn(window - 1) };
}

const failed = (code: string, text: string): McpResult => ({ ok: false, code, text });
const bytes = (text: string) => Buffer.byteLength(text);

export function createToolRunner(options: ToolRunnerOptions): ToolRunner {
	const { logger } = options;
	const byName = checkTools(options.tools);
	const counter = options.counter ?? memoryCounter();
	const limits = {
		perPerson: 60,
		perOrg: 600,
		windowMs: 60_000,
		inputBytes: 1_000_000,
		outputBytes: 200_000,
		...options.limits,
	};

	const allowed = async (tool: McpTool, principal: Principal) =>
		tool.permission === null || (await options.can(principal, tool.permission));
	const included = async (tool: McpTool, principal: Principal) =>
		tool.feature === undefined ||
		(options.hasFeature !== undefined && (await options.hasFeature(principal.orgId, tool.feature)));

	async function overLimit({ userId, orgId }: Principal): Promise<boolean> {
		const count = async (key: string, max: number) =>
			(await counter.increment(`mcp:${key}`, { ttlMs: limits.windowMs })) > max;
		try {
			if (await count(`user:${userId}`, limits.perPerson)) return true;
			return orgId !== null && (await count(`org:${orgId}`, limits.perOrg));
		} catch (err) {
			// like the app's own rate limits: a broken counter must not take the feature down
			logger.error({ err }, "mcp rate limit counter failed");
			return false;
		}
	}

	/** Runs `execute` within its time, and checks what it answers. */
	async function execute(tool: McpTool, input: unknown, call: McpCall): Promise<McpResult> {
		const timeoutMs = tool.timeoutMs ?? 30_000;
		const timeout = AbortSignal.timeout(timeoutMs);
		const signal = call.signal ? AbortSignal.any([timeout, call.signal]) : timeout;
		const maybeDone =
			tool.effect === "read" ? "" : " It may have gone through: check before trying again.";
		let stop = () => {};
		const stopped = new Promise<"stopped">((resolve) => {
			stop = () => resolve("stopped");
			if (signal.aborted) stop();
			else signal.addEventListener("abort", stop, { once: true });
		});
		try {
			const work = Promise.resolve().then(() =>
				tool.execute({
					input,
					principal: call.principal,
					signal,
					progress: (message) => call.progress?.(message),
					callId: call.callId,
					...repeatKeysFor(call, tool.name, input),
				}),
			);
			const answer = await Promise.race([work, stopped]);
			if (answer === "stopped") {
				work.catch((err) => logger.warn({ err, tool: tool.name }, "mcp tool failed after its end"));
				return timeout.aborted
					? failed("TIMEOUT", `This took longer than ${timeoutMs / 1000} seconds.${maybeDone}`)
					: failed("CANCELLED", `The call was cancelled.${maybeDone}`);
			}
			const data = await tool.output.parseAsync(answer);
			const json = JSON.stringify(data ?? null);
			const text = tool.text ? tool.text(data) : json;
			if (Math.max(bytes(text), bytes(json)) > limits.outputBytes) {
				return failed("OUTPUT_TOO_LARGE", "The answer is too large. Ask for less at a time.");
			}
			return { ok: true, data, text };
		} catch (err) {
			if (err instanceof AppError && err.status < 500) return failed(err.code, err.message);
			logger.error({ err, tool: tool.name, callId: call.callId }, "mcp tool failed");
			return failed("INTERNAL_ERROR", `Something went wrong (${call.callId}).${maybeDone}`);
		} finally {
			signal.removeEventListener("abort", stop);
		}
	}

	async function guarded(name: string, input: unknown, call: McpCall): Promise<McpResult> {
		if (await overLimit(call.principal)) {
			return failed("RATE_LIMITED", "Too many calls. Wait a minute and try again.");
		}
		const tool = byName.get(name);
		const missing = failed("UNKNOWN_TOOL", `There is no tool called "${name}".`);
		if (!tool) return missing;
		const refusal = async () => {
			// a forbidden tool answers like a missing one, so nobody learns what they may not use
			if (!(await allowed(tool, call.principal))) return missing;
			if (await included(tool, call.principal)) return null;
			return failed("FEATURE_NOT_INCLUDED", "Your organisation's plan does not include this.");
		};
		const refused = await refusal();
		if (refused) return refused;
		if (bytes(JSON.stringify(input ?? {})) > limits.inputBytes) {
			return failed("INPUT_TOO_LARGE", "The request is too large. Send less at a time.");
		}
		const parsed = await tool.input.safeParseAsync(input ?? {});
		if (!parsed.success) {
			const wrong = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
			return failed("INVALID_INPUT", wrong.slice(0, 10).join("\n"));
		}
		if (tool.effect === "destructive" && call.confirm) {
			if (!(await call.confirm(tool, parsed.data))) {
				return failed("DECLINED", "The person said no. Don't try this again unless they ask.");
			}
			// answering can take minutes, and access may have ended meanwhile
			const refusedNow = await refusal();
			if (refusedNow) return refusedNow;
		}
		if (call.signal?.aborted) return failed("CANCELLED", "The call was cancelled.");
		const result = await execute(tool, parsed.data, call);
		if (tool.effect !== "read") {
			const write: McpWrite = {
				tool: tool.name,
				effect: tool.effect,
				principal: call.principal,
				clientId: call.clientId,
				callId: call.callId,
				ok: result.ok,
				...(result.ok ? {} : { code: result.code }),
			};
			await options.onWrite?.(write).catch((err) => {
				// the write already happened: losing its answer too would only invite a second one
				logger.error({ err, callId: call.callId, tool: tool.name }, "mcp write not recorded");
			});
		}
		return result;
	}

	return {
		tools: options.tools,
		async available(principal) {
			const checks = await Promise.all(
				options.tools.map(
					async (tool) => (await allowed(tool, principal)) && (await included(tool, principal)),
				),
			).catch((err) => {
				logger.error({ err }, "mcp tools could not be listed");
				throw new Error("Something went wrong. Try again.");
			});
			return options.tools.filter((_, i) => checks[i]);
		},
		run: (name, input, call) =>
			guarded(name, input, call).catch((err) => {
				logger.error({ err, tool: name, callId: call.callId }, "mcp call failed");
				return failed("INTERNAL_ERROR", `Something went wrong (${call.callId}).`);
			}),
	};
}
