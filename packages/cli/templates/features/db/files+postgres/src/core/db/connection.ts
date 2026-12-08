import type { ClientBase } from "pg";

/**
 * Runs on every new pooled connection before it is handed out (awaited; a throw drops the
 * connection). Per-session settings go here.
 */
export async function connectionSetup(client: ClientBase): Promise<void> {
	// e.g. await client.query("set statement_timeout = '30s'");
	void client;
}
