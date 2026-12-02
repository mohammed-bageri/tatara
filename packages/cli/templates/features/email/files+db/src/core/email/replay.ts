import { memoryReplayGuard } from "@tatara/email";

/** Mailgun signing tokens seen in the last 15 minutes, in this process (the app has no shared cache). */
export const replayGuard = memoryReplayGuard();
