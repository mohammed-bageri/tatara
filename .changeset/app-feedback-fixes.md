---
"@tatara/keycloak": minor
"@tatara/cli": minor
"@tatara/ai": minor
"@tatara/storage": patch
"@tatara/testing": patch
"@tatara/email": patch
"@tatara/notifications": patch
"@tatara/http": patch
---

Comprehensive fixes for app feedback:
- **keycloak**: Add optional jwksUrl for in-cluster apps; fix service detection using client credential claims; fix concurrent first-user sync race
- **cli**: Add Dockerfile variant for Temporal (node:24-slim for glibc); env schema validation for storage drivers; document onConnect hook for pg Pool
- **ai**: Add maxRetries:0 to OpenAI SDK; preserve usage/cost in generateJson errors; expose finishReason; add MAX_TOKENS error; embeddings report usage/cost and batch Gemini requests; add timeout/signal support
- **storage**: Encode keys in publicUrl; don't cache failed ensureBucket; S3 handles 403 correctly
- **testing**: Reset sequences for all tables
- **email**: Add timeout to Mailgun requests
- **notifications**: Add timeout to Twilio and FCM requests
- **http**: Document rate-limit Retry-After calculation needs
