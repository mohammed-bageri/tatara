---
"@tatara/storage": patch
---

Local driver `list(prefix)` walks only the prefix's directory and skips files and folders a concurrent delete removes mid-walk, instead of failing with ENOENT.
