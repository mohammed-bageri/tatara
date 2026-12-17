---
"@tatara/ai": minor
---

Require `openai@^7` and `@google/genai@^3`. Gemini stays on the `v1beta` API that SDK 3 no longer defaults to (v1 lacks the `-latest` aliases, preview models and context caching); set the new `apiVersion` option or `GOOGLE_GENAI_API_VERSION` to change it.
