import { defineConfig } from "tsdown";
import { libraryConfig } from "../../tsdown.base.ts";

export default defineConfig(
	libraryConfig({
		index: "src/index.ts",
		ai: "src/ai.ts",
		commands: "src/commands.ts",
		testing: "src/testing.ts",
	}),
);
