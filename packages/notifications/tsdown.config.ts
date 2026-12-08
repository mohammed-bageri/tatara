import { defineConfig } from "tsdown";
import { libraryConfig } from "../../tsdown.base.ts";

export default defineConfig(
	libraryConfig({
		index: "src/index.ts",
		drizzle: "src/drizzle.ts",
		prisma: "src/prisma.ts",
		routes: "src/routes.ts",
	}),
);
