import { expect, it } from "vitest";
import { startApp } from "../test/app.ts";
import { connectThroughSignIn } from "./testing.ts";

it("signs in again and again while tests empty the database in between", async () => {
	const app = await startApp({ mode: "address" });
	try {
		for (let i = 0; i < 4; i++) {
			app.db.jwks?.splice(0);
			const { client } = await connectThroughSignIn({
				fetch: (url, init) => fetch(url, init),
				auth: app.auth,
				authOptions: app.authOptions,
				cookie: app.cookies.sara ?? "",
				slug: "acme",
			});
			expect((await client.listTools()).tools).toHaveLength(3);
		}
	} finally {
		await app.close();
	}
});
