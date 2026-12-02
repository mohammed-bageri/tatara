---
"@tatara/ai": patch
---

`sseResponse` no longer sends a provider's raw error text (`AI_ERROR`) to clients, and Gemini replays only text, function calls and thought fields from `providerData`.
