import { afterEach, expect, it, vi } from "vitest";
import { geminiProvider } from "./gemini.ts";

const constructed = vi.hoisted(() => [] as unknown[]);
vi.mock("@google/genai", () => ({
	GoogleGenAI: class {
		models = {
			generateContent: async () => ({
				candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
			}),
		};
		constructor(options: unknown) {
			constructed.push(options);
		}
	},
}));

afterEach(() => {
	constructed.length = 0;
	vi.unstubAllEnvs();
});

it("stays on v1beta, which SDK 3 no longer defaults to", async () => {
	vi.stubEnv("GOOGLE_GENAI_API_VERSION", "");
	await geminiProvider({ apiKey: "k" }).generate({ prompt: "hi" });
	expect(constructed).toEqual([{ apiKey: "k", apiVersion: "v1beta" }]);
});

it("takes the API version from the options, else leaves GOOGLE_GENAI_API_VERSION to the SDK", async () => {
	vi.stubEnv("GOOGLE_GENAI_API_VERSION", "beta");
	await geminiProvider({ apiKey: "k", apiVersion: "v1" }).generate({ prompt: "hi" });
	await geminiProvider({ apiKey: "k" }).generate({ prompt: "hi" });
	expect(constructed).toEqual([{ apiKey: "k", apiVersion: "v1" }, { apiKey: "k" }]);
});
