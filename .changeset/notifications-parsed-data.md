---
"@tatara/notifications": patch
---

fix(notifications): queue validated/parsed data instead of raw input

The notifier now queues the parsed/validated data value so Date objects and other complex types survive JSON serialization consistently in the job payload.
