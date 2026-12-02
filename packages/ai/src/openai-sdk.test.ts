import { expect, it, vi } from "vitest";
import { openaiProvider } from "./openai.ts";

const constructed = vi.hoisted(() => [] as unknown[]);
vi.mock("openai", () => ({
	default: class {
		chat = {
			completions: {
				create: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
			},
		};
		constructor(options: unknown) {
			constructed.push(options);
		}
	},
}));

it("builds the SDK with its own retries off: the client retries and falls back", async () => {
	await openaiProvider({ apiKey: "k" }).generate({ prompt: "hi" });
	expect(constructed).toEqual([{ apiKey: "k", maxRetries: 0 }]);
});
