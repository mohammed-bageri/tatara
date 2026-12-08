import { cache } from "#core/cache/index";

/** Mailgun signing tokens seen in the last 15 minutes, shared by every replica. */
export const replayGuard = cache;
