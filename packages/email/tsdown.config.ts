import { defineConfig } from "tsdown";
import { libraryConfig } from "../../tsdown.base.ts";

export default defineConfig(
	libraryConfig({
		index: "src/index.ts",
		commands: "src/commands.ts",
		drizzle: "src/drizzle.ts",
		prisma: "src/prisma.ts",
	}),
);
