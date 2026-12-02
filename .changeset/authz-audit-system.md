---
"@tatara/authz": patch
---

Role grants and overlays made without an acting user (CLI commands, org-creation hooks) are audited as `system` instead of not at all.
