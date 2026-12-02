import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hashContent } from "../project/hashes.ts";
import { newApp, shellQuote } from "./new.ts";

it("records hashes without installing", async () => {
	const root = await newApp(join(mkdtempSync(join(tmpdir(), "tatara-new-")), "app"), {
		yes: true,
		install: false,
		git: false,
		orm: "none",
		db: "none",
		auth: "none",
		pm: "pnpm",
	});
	const config = JSON.parse(readFileSync(join(root, "tatara.json"), "utf8")) as {
		version: string;
		generated?: { cli: string; files: Record<string, string> };
	};
	expect(config.generated?.cli).toBe(config.version);
	expect(config.generated?.files["src/apps/http.ts"]).toBe(
		hashContent(readFileSync(join(root, "src/apps/http.ts"), "utf8")),
	);
	// codemods ask about these too, so they must be recorded
	expect(config.generated?.files[".env.example"]).toBe(
		hashContent(readFileSync(join(root, ".env.example"), "utf8")),
	);
	expect(config.generated?.files[".env"]).toBeUndefined();
	expect(config.generated?.files["tatara.json"]).toBeUndefined();
});

it("quotes the cd hint when the path needs it", () => {
	expect(shellQuote("my-app")).toBe("my-app");
	expect(shellQuote("../apps/my-app")).toBe("../apps/my-app");
	expect(shellQuote("my app")).toBe('"my app"');
	expect(shellQuote("it's $HOME")).toBe('"it\'s \\$HOME"');
});
