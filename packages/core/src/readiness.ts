type Check = () => Promise<void>;

export type ReadinessStatus = "ok" | "failed" | "timeout";

export interface ReadinessOptions {
	/** while true, the process is not ready whatever its checks say (it is shutting down) */
	isShuttingDown?: () => boolean;
	/** a check that has not settled after this long counts as failed (default 2 s) */
	checkTimeoutMs?: number;
}

export interface ReadinessResult {
	ready: boolean;
	checks: Record<string, ReadinessStatus>;
	/** present once shutdown has started: the load balancer should stop sending traffic */
	shuttingDown?: true;
}

export function createReadiness(options: ReadinessOptions = {}) {
	const checks = new Map<string, Check>();
	const checkTimeoutMs = options.checkTimeoutMs ?? 2_000;

	async function runCheck(check: Check): Promise<ReadinessStatus> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => resolve("timeout"), checkTimeoutMs);
		});
		try {
			return await Promise.race([check().then(() => "ok" as const), timedOut]);
		} catch {
			return "failed";
		} finally {
			clearTimeout(timer);
		}
	}

	return {
		/** Registers a dependency checked by GET /ready (database, redis, …). */
		registerReadinessCheck(name: string, check: Check): void {
			checks.set(name, check);
		},
		async runReadinessChecks(): Promise<ReadinessResult> {
			if (options.isShuttingDown?.()) return { ready: false, checks: {}, shuttingDown: true };
			const results = await Promise.all(
				[...checks].map(async ([name, check]) => [name, await runCheck(check)] as const),
			);
			return {
				ready: results.every(([, status]) => status === "ok"),
				checks: Object.fromEntries(results),
			};
		},
	};
}
