import type { CoreLogger } from "./logger.ts";

type Hook = () => Promise<void> | void;

/**
 * `drain` hooks stop taking work and finish what is in flight (servers, workers, consumers, cron);
 * `close` hooks run after every drain hook and close what that work used (pools, Redis, brokers).
 */
export type ShutdownPhase = "drain" | "close";

export interface ShutdownHookOptions {
	/** default `drain`: hooks registered without one keep running in registration order, reversed */
	phase?: ShutdownPhase;
	/** how long shutdown waits for this hook before moving on (default `hookTimeoutMs`) */
	timeoutMs?: number;
}

export interface LifecycleOptions {
	/** how long shutdown waits for `waitUntil` work before giving up (default 10 s) */
	shutdownTimeoutMs?: number;
	/** how long shutdown waits for one hook before counting it failed and moving on (default 10 s) */
	hookTimeoutMs?: number;
	/** replaces `process.exit` (tests) */
	exit?: (code: number) => void;
}

class HookTimeoutError extends Error {
	constructor(name: string, timeoutMs: number) {
		super(`shutdown hook "${name}" did not finish within ${timeoutMs}ms`);
		this.name = "HookTimeoutError";
	}
}

export function createLifecycle(options: LifecycleOptions = {}) {
	const timeoutMs = options.shutdownTimeoutMs ?? 10_000;
	const hookTimeoutMs = options.hookTimeoutMs ?? 10_000;
	const exit = options.exit ?? ((code: number) => process.exit(code));
	const hooks: { name: string; run: Hook; phase: ShutdownPhase; timeoutMs: number }[] = [];
	const pending = new Set<Promise<unknown>>();
	let running: Promise<void> | undefined;
	let exitCode = 0;
	let signalsHandled = false;

	/**
	 * Registers cleanup that runs on SIGTERM/SIGINT or `shutdown()`: every `drain` hook, then every
	 * `close` hook, each phase last registered first.
	 */
	function onShutdown(name: string, run: Hook, hookOptions: ShutdownHookOptions = {}): void {
		hooks.push({
			name,
			run,
			phase: hookOptions.phase ?? "drain",
			timeoutMs: hookOptions.timeoutMs ?? hookTimeoutMs,
		});
	}

	/** Work that shutdown waits for (bounded by the timeout) before running hooks. */
	function waitUntil(promise: Promise<unknown>): void {
		const tracked = promise.finally(() => pending.delete(tracked));
		pending.add(tracked);
		tracked.catch(() => {});
	}

	/** True from the moment shutdown starts: readiness reports not ready so traffic moves away. */
	function isShuttingDown(): boolean {
		return running !== undefined;
	}

	async function bounded<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(onTimeout()), ms);
		});
		try {
			return await Promise.race([work, timedOut]);
		} finally {
			clearTimeout(timer);
		}
	}

	async function drain(logger?: CoreLogger): Promise<void> {
		if (pending.size === 0) return;
		try {
			await bounded(
				Promise.allSettled([...pending]),
				timeoutMs,
				() => new Error("waitUntil timeout"),
			);
		} catch {
			logger?.info({ pending: pending.size, timeoutMs }, "gave up waiting for in-flight work");
		}
	}

	async function runHooks(logger?: CoreLogger): Promise<boolean> {
		let failed = false;
		const ordered = [
			...hooks.filter((h) => h.phase === "drain").reverse(),
			...hooks.filter((h) => h.phase === "close").reverse(),
		];
		for (const hook of ordered) {
			try {
				await bounded(
					Promise.resolve().then(hook.run),
					hook.timeoutMs,
					() => new HookTimeoutError(hook.name, hook.timeoutMs),
				);
			} catch (error) {
				failed = true;
				logger?.error({ err: error, hook: hook.name }, "shutdown hook failed");
			}
		}
		return failed;
	}

	/**
	 * Runs every hook once; exits 1 if any hook failed, else `code`. Calls made while shutdown runs
	 * wait for the same run (a non-zero code among them wins).
	 */
	function shutdown(code = 0, logger?: CoreLogger): Promise<void> {
		if (code !== 0) exitCode = code;
		running ??= (async () => {
			await drain(logger);
			const failed = await runHooks(logger);
			// a failed cleanup must not look like a clean exit to the process supervisor
			exit(failed ? 1 : exitCode);
		})();
		return running;
	}

	/** Shuts down on SIGTERM/SIGINT; registers its listeners once however often it is called. */
	function handleSignals(logger: CoreLogger): void {
		if (signalsHandled) return;
		signalsHandled = true;
		for (const signal of ["SIGTERM", "SIGINT"] as const) {
			process.once(signal, () => {
				logger.info({ signal }, "shutting down");
				void shutdown(0, logger);
			});
		}
	}

	return { onShutdown, waitUntil, shutdown, handleSignals, isShuttingDown };
}
