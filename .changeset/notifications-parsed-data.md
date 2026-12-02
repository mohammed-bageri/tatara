---
"@tatara/notifications": patch
---

`notify()` queues the schema-parsed data (defaults and transforms applied), not the raw input. Senders' `SendOptions` now also carry `orgId` and `language`.
