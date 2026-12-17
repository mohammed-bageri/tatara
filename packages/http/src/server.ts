import { type ServerType, serve } from "@hono/node-server";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { type CoreLogger, handleSignals, onShutdown } from "@tatara/core";
import type { HttpEnv } from "./app.ts";

/** Stops accepting, lets in-flight requests finish for `drainMs`, then drops what is left. */
function closeServer(server: ServerType, drainMs: number): Promise<void> {
	return new Promise<void>((resolve) => {
		const forced = setTimeout(() => {
			if ("closeAllConnections" in server) server.closeAllConnections();
		}, drainMs);
		server.close(() => {
			clearTimeout(forced);
			resolve();
		});
		// idle keep-alive sockets would otherwise hold close() open until the client hangs up
		if ("closeIdleConnections" in server) server.closeIdleConnections();
	});
}

/**
 * Hono's `serve()` from `@hono/node-server`, plus a listening log line, graceful shutdown (stop
 * accepting, drain in-flight requests on SIGTERM) and an `onServer` hook.
 */
export function startServer<E extends HttpEnv>(
	app: OpenAPIHono<E>,
	options: {
		port: number;
		name: string;
		logger: CoreLogger;
		/** runs once the server exists, e.g. to attach a websocket server to it */
		onServer?: (server: ServerType) => void;
		/** how long shutdown lets in-flight requests finish before closing their connections (default 10 s) */
		drainTimeoutMs?: number;
	},
) {
	const { port, name, logger } = options;
	const drainMs = options.drainTimeoutMs ?? 10_000;
	const server = serve({ fetch: app.fetch, port }, (info) => {
		logger.info(
			{ port: info.port, app: name },
			`${name} listening on http://localhost:${info.port}`,
		);
	});
	options.onServer?.(server);
	onShutdown(`${name}-http`, () => closeServer(server, drainMs), {
		phase: "drain",
		timeoutMs: drainMs + 1_000,
	});
	handleSignals(logger);
	return server;
}
