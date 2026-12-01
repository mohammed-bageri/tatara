---
"@tatara/ai": minor
---

Gemini thinking budget: `geminiProvider({ thinkingBudget })` and `generateText`/`generateJson({ thinkingBudget })` (per call wins) send `thinkingConfig: { thinkingBudget }`; unset sends none. Thinking tokens (`thoughtsTokenCount`) now count in `usage.completionTokens` and `costUsd` at the output price, and are reported as `usage.thoughtTokens`. Before, Gemini 2.5 cost estimates left thinking out.
