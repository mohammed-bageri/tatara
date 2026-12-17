import { loggerDestination, loggerOptions } from "@tatara/core";
import { pino } from "pino";
import { env } from "#core/config/env";
// tatara:slot imports

export const logger = pino(
	{
		...loggerOptions({
			env: env.NODE_ENV,
			level: env.LOG_LEVEL,
			service: "__APP_NAME__",
			prettyStream: true,
		}),
		// tatara:slot logger-options
	},
	await loggerDestination(env.NODE_ENV),
);

export type Logger = typeof logger;
