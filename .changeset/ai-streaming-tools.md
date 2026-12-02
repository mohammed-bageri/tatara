---
"@tatara/ai": minor
---

Streaming (`ai.stream`, with `sseResponse` for Hono routes), tool calling (`defineTool`, `tools` on `generateText`, the bounded `runTools` loop), JSON Schema structured output in `generateJson` (OpenAI `json_schema`, Gemini `responseJsonSchema`, JSON mode otherwise), retry profiles (`retry: "interactive" | "batch" | "none"`) and a per-call `deadlineMs` whose `AITimeoutError.late` still settles with the billed reply. `@tatara/ai/testing` exports a deterministic fake provider (`fakeProvider`, `createFakeAI`). `embed` throws `EmbeddingDimensionError` when a vector is not the requested (or the provider's `embeddingDimensions`) length, and `cosineSimilarity` throws it for vectors of different lengths instead of comparing a prefix.
