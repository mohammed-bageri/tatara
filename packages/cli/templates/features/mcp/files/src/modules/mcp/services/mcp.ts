import { createConnections, createMcp, createToolRunner } from "@tatara/mcp";
import { logger } from "#core/logging/logger";
import { mcpSignInOptions } from "#modules/mcp/services/sign-in";
import { auth } from "#modules/users/services/auth";
import { mcpTools } from "#generated/mcpTools";
// tatara:slot imports

/** Runs every module's mcp-tools/*.ts: permission, plan, limits and records are checked here. */
export const toolRunner = createToolRunner({
	tools: mcpTools,
	logger,
	// tatara:slot options
});

export const mcp = createMcp({
	auth,
	authOptions: mcpSignInOptions,
	runner: toolRunner,
	name: "__APP_NAME__",
	version: "1.0.0",
	logger,
});

/** The AI products people connected. */
export const connections = createConnections({ auth, authOptions: mcpSignInOptions });
