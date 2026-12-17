import { startServer } from "@tatara/http";
import { app } from "#apps/api/app";
import { env } from "#core/config/env";
import { logger } from "#core/logging/logger";
// tatara:slot imports

// Hono's serve() from @hono/node-server, plus graceful shutdown
startServer(app, {
	port: env.PORT,
	name: "api",
	logger,
	// tatara:slot server-options
});
// tatara:slot start
