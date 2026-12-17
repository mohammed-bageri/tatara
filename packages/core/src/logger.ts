import type { DestinationStream, Logger, LoggerOptions } from "pino";

/** The app's pino logger; commands and shutdown hooks log through it. */
export type CoreLogger = Logger;

type Severity = "DEBUG" | "INFO" | "WARNING" | "ERROR" | "CRITICAL";

const SEVERITIES: Record<string, Severity> = {
	trace: "DEBUG",
	debug: "DEBUG",
	info: "INFO",
	warn: "WARNING",
	error: "ERROR",
	fatal: "CRITICAL",
};

/** Cloud Logging reads `severity`, not pino's numeric `level`. */
export function levelToSeverity(label: string): Severity {
	return SEVERITIES[label] ?? "INFO";
}

export interface LoggerConfig {
	env: "development" | "test" | "production";
	level: string;
	/** written to every line as `service` */
	service: string;
	/**
	 * Development only: leave pretty-printing to `loggerDestination()` instead of a worker
	 * transport, which bundlers such as Hono CLI's cannot resolve.
	 */
	prettyStream?: boolean;
}

/** pino options: pretty in development, Cloud Logging fields in production, plain in test. */
export function loggerOptions({ env, level, service, prettyStream }: LoggerConfig): LoggerOptions {
	const base: LoggerOptions = { level, base: { service } };
	if (env === "development" && prettyStream) return base;
	if (env === "development") {
		return {
			...base,
			transport: {
				target: "pino-pretty",
				options: { colorize: true, ignore: "pid,hostname,service" },
			},
		};
	}
	if (env === "production") {
		return {
			...base,
			messageKey: "message",
			formatters: {
				level: (label, number) => ({ severity: levelToSeverity(label), level: number }),
			},
		};
	}
	return base;
}

/**
 * pino's destination: in development, pretty lines on stderr (so a tool's JSON on stdout stays
 * clean); elsewhere `undefined`, pino's stdout, without loading pino-pretty.
 */
export async function loggerDestination(env: string): Promise<DestinationStream | undefined> {
	if (env !== "development") return undefined;
	const { default: pretty } = await import("pino-pretty");
	return pretty({ colorize: true, ignore: "pid,hostname,service", destination: 2 });
}
