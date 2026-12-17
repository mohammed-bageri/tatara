import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createLocalDefault, levelToSeverity, loggerDestination, loggerOptions } from "./index.ts";

const pretty = vi.hoisted(() => vi.fn((options: unknown) => ({ options })));
vi.mock("pino-pretty", () => ({ default: pretty }));

describe("createLocalDefault", () => {
	it("applies the local default outside production", () => {
		expect(createLocalDefault(false)(z.url(), "http://x.test").parse(undefined)).toBe(
			"http://x.test",
		);
	});
	it("requires the value in production", () => {
		expect(() => createLocalDefault(true)(z.url(), "http://x.test").parse(undefined)).toThrow();
	});
});

describe("levelToSeverity", () => {
	it.each([
		["trace", "DEBUG"],
		["debug", "DEBUG"],
		["info", "INFO"],
		["warn", "WARNING"],
		["error", "ERROR"],
		["fatal", "CRITICAL"],
		["custom", "INFO"],
	])("maps %s to %s", (label, severity) => expect(levelToSeverity(label)).toBe(severity));
});

describe("loggerOptions", () => {
	it("writes severity, message and service in production", () => {
		const lines: string[] = [];
		const log = pino(loggerOptions({ env: "production", level: "info", service: "svc" }), {
			write: (line: string) => {
				lines.push(line);
			},
		});
		log.error("boom");
		expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
			severity: "ERROR",
			message: "boom",
			service: "svc",
		});
	});
	it("uses pino-pretty in development", () => {
		expect(
			loggerOptions({ env: "development", level: "info", service: "svc" }).transport,
		).toMatchObject({
			target: "pino-pretty",
		});
	});
	it("drops the worker transport in development with prettyStream", () => {
		expect(
			loggerOptions({ env: "development", level: "info", service: "svc", prettyStream: true })
				.transport,
		).toBeUndefined();
	});
	it("is plain in test", () => {
		expect(
			loggerOptions({ env: "test", level: "silent", service: "svc" }).transport,
		).toBeUndefined();
	});
});

describe("loggerDestination", () => {
	it("pretty-prints development logs to stderr in-process", async () => {
		pretty.mockClear();
		expect(await loggerDestination("development")).toEqual({
			options: { colorize: true, ignore: "pid,hostname,service", destination: 2 },
		});
	});
	it("never loads pino-pretty outside development", async () => {
		pretty.mockClear();
		expect(await loggerDestination("production")).toBeUndefined();
		expect(await loggerDestination("test")).toBeUndefined();
		expect(pretty).not.toHaveBeenCalled();
	});
});
