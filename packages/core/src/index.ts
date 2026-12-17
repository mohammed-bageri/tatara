/** @tatara/core: commands (and deploy), lifecycle, readiness, logger options, env, crypto, text, async helpers (timeout, retry/backoff) and locks. */
import { createLifecycle } from "./lifecycle.ts";
import { createReadiness } from "./readiness.ts";

export {
	type BackoffPolicy,
	backoff,
	type ExponentialBackoff,
	mapWithConcurrency,
	type RetryOptions,
	retry,
	sleep,
	TimeoutError,
	withTimeout,
} from "./async.ts";
export {
	type CommandContext,
	type CommandDefinition,
	type CommandLedger,
	defineCommand,
	flag,
	noArgs,
	parseFlags,
	runCommand,
	runDeploy,
} from "./commands.ts";
export { createLocalDefault } from "./config.ts";
export {
	CODE_ALPHABET,
	createEncryption,
	type Encryption,
	type EncryptionOptions,
	hashToken,
	isSealed,
	type KeyRingCheckOptions,
	type KeyRingOptions,
	numericCode,
	parseKeyRing,
	randomCode,
	randomToken,
	type SealFormat,
	safeEqual,
	validateKeyRing,
} from "./crypto.ts";
export {
	createLifecycle,
	type LifecycleOptions,
	type ShutdownHookOptions,
	type ShutdownPhase,
} from "./lifecycle.ts";
export {
	createLock,
	type Lock,
	type LockOptions,
	type LockResult,
	type LockStore,
} from "./lock.ts";
export {
	type CoreLogger,
	type LoggerConfig,
	levelToSeverity,
	loggerDestination,
	loggerOptions,
} from "./logger.ts";
export {
	createReadiness,
	type ReadinessOptions,
	type ReadinessResult,
	type ReadinessStatus,
} from "./readiness.ts";
export {
	type CleanTextOptions,
	cleanText,
	type SafeUrlOptions,
	safeUrl,
	text,
	url,
} from "./sanitize.ts";

// the app-wide instances; creating them only allocates state
const lifecycle = createLifecycle();
const readiness = createReadiness({ isShuttingDown: lifecycle.isShuttingDown });
export const { onShutdown, waitUntil, shutdown, handleSignals, isShuttingDown } = lifecycle;
export const { registerReadinessCheck, runReadinessChecks } = readiness;
