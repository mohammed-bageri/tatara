import type { EmbedContentParameters, GenerateContentParameters } from "@google/genai";
import { AIError, classifyByMessage } from "./errors.ts";
import type { AIProvider, AIRequest } from "./types.ts";

/** The part of `GoogleGenAI` the provider calls; pass one as `client` to reuse or fake it. */
export interface GeminiClient {
	models: {
		generateContent(params: GenerateContentParameters): Promise<{
			text?: string | undefined;
			usageMetadata?:
				| {
						promptTokenCount?: number | undefined;
						candidatesTokenCount?: number | undefined;
						thoughtsTokenCount?: number | undefined;
						totalTokenCount?: number | undefined;
				  }
				| undefined;
			promptFeedback?: { blockReason?: string | undefined } | undefined;
			candidates?: { finishReason?: string | undefined }[] | undefined;
		}>;
		embedContent(params: EmbedContentParameters): Promise<{
			embeddings?: { values?: number[] }[];
			usageMetadata?: { totalTokenCount?: number };
		}>;
		embedContent(params: EmbedContentParameters): Promise<{
			embeddings?: { values?: number[] }[];
			usageMetadata?: { totalTokenCount?: number };
		}>;
	};
}

export interface GeminiOptions {
	/** Unset or empty: the provider counts as not configured */
	apiKey?: string | undefined;
	/** Default "gemini-2.5-flash"; handles text and files */
	model?: string;
	/** Default "gemini-embedding-001". Changing it invalidates every stored vector. */
	embeddingModel?: string;
	/** Output dimensions for `embed`; the model's native size when unset */
	embeddingDimensions?: number;
	/**
	 * Tokens a thinking model may spend before answering; a request's `thinkingBudget` wins.
	 * 0 turns thinking off on 2.5 Flash, -1 lets the model decide. Unset: the model's default.
	 */
	thinkingBudget?: number;
	client?: GeminiClient;
}

const SAFETY_FINISH = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII"]);

export function classifyGeminiError(error: unknown): AIError {
	return classifyByMessage(error, "Gemini");
}

function contents(request: AIRequest): GenerateContentParameters["contents"] {
	if (!request.file) return request.prompt;
	return [
		{
			inlineData: {
				mimeType: request.file.mimeType,
				data: Buffer.from(request.file.data).toString("base64"),
			},
		},
		{ text: request.prompt },
	];
}

export function geminiProvider(options: GeminiOptions): AIProvider {
	const model = options.model ?? "gemini-2.5-flash";
	const embeddingModel = options.embeddingModel ?? "gemini-embedding-001";
	let client: Promise<GeminiClient> | undefined = options.client
		? Promise.resolve(options.client)
		: undefined;
	const getClient = () => {
		client ??= import("@google/genai").then(
			({ GoogleGenAI }) => new GoogleGenAI({ apiKey: options.apiKey ?? "" }),
		);
		return client;
	};

	return {
		configured: Boolean(options.apiKey) || options.client !== undefined,
		label: "Gemini",
		embeddingModel,
		classifyError: classifyGeminiError,
		async generate(request) {
			const used = request.model ?? model;
			const config: NonNullable<GenerateContentParameters["config"]> = {};
			if (request.jsonMode) config.responseMimeType = "application/json";
			if (request.system !== undefined) config.systemInstruction = request.system;
			if (request.temperature !== undefined) config.temperature = request.temperature;
			if (request.maxTokens !== undefined) config.maxOutputTokens = request.maxTokens;
			const thinkingBudget = request.thinkingBudget ?? options.thinkingBudget;
			if (thinkingBudget !== undefined) config.thinkingConfig = { thinkingBudget };
			const response = await (await getClient()).models.generateContent({
				model: used,
				contents: contents(request),
				...(Object.keys(config).length ? { config } : {}),
			});
			const finishReason = response.candidates?.[0]?.finishReason;
			const blocked =
				response.promptFeedback?.blockReason ??
				(SAFETY_FINISH.has(finishReason ?? "") ? finishReason : undefined);
			if (blocked) {
				throw new AIError(
					`AI generation was blocked by safety filters (${blocked}). Please revise your input.`,
					"SAFETY_FILTER",
				);
			}
			if (finishReason === "MAX_TOKENS") {
				throw new AIError(
					"AI generation was truncated due to token limit. Increase maxTokens or reduce prompt size.",
					"MAX_TOKENS",
				);
			}
			const u = response.usageMetadata;
			const promptTokens = u?.promptTokenCount ?? 0;
			const thoughtTokens = u?.thoughtsTokenCount;
			// thoughts are billed as output, so they count as completion tokens
			const completionTokens = (u?.candidatesTokenCount ?? 0) + (thoughtTokens ?? 0);
			return {
				text: response.text ?? "",
				model: used,
				usage: u
					? {
							promptTokens,
							completionTokens,
							totalTokens: u.totalTokenCount ?? promptTokens + completionTokens,
							...(thoughtTokens === undefined ? {} : { thoughtTokens }),
						}
					: undefined,
				finishReason,
				raw: response,
			};
		},
		async embed(texts, { dimensions }) {
			const size = dimensions ?? options.embeddingDimensions;
			const BATCH_SIZE = 100;
			const batches: string[][] = [];
			for (let i = 0; i < texts.length; i += BATCH_SIZE) {
				batches.push(texts.slice(i, i + BATCH_SIZE));
			}
			const allEmbeddings: number[][] = [];
			let totalTokens = 0;
			for (const batch of batches) {
				const res = await (await getClient()).models.embedContent({
					model: embeddingModel,
					contents: batch,
					...(size === undefined ? {} : { config: { outputDimensionality: size } }),
				});
				const embeddings = (res.embeddings ?? []).map((e) => {
					if (!e.values || e.values.length === 0) {
						throw new Error("Missing embedding vector from Gemini");
					}
					return e.values;
				});
				allEmbeddings.push(...embeddings);
				totalTokens += res.usageMetadata?.totalTokenCount ?? 0;
			}
			return {
				embeddings: allEmbeddings,
				usage:
					totalTokens > 0
						? { promptTokens: totalTokens, completionTokens: 0, totalTokens }
						: undefined,
			};
		},
	};
}
