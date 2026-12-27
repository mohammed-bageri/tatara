/** Test helper: the official client, connected to the app's tools without a network or sign-in. */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { Principal } from "@tatara/auth";
import type { ToolRunner } from "./run.ts";
import { serverFactory } from "./server.ts";

export async function connectTestClient(runner: ToolRunner, principal: Principal): Promise<Client> {
	const [here, there] = InMemoryTransport.createLinkedPair();
	const server = serverFactory({ runner, name: "test", version: "0.0.0" })(
		principal,
		"test-client",
	);
	await server.connect(there as never);
	const client = new Client({ name: "test-client", version: "0.0.0" });
	await client.connect(here);
	return client;
}
