import { createApiKeys } from "@tatara/auth";
import { logger } from "#core/logging/logger";
import { apiKeyStore } from "#modules/api-keys/services/store";

/** Org-bound API keys (`tk_…`): only their hash is stored; each acts with its scopes only. */
export const apiKeys = createApiKeys({
	store: apiKeyStore,
	onTouchError: (err) => logger.warn({ err }, "could not record an API key's last use"),
});
