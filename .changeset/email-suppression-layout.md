---
"@tatara/email": patch
---

An "unsubscribed" suppression cancels only jobs with an unsubscribe link; bounces and complaints still cancel every job. The layout drops a `primaryColor` that isn't a hex or named color, and a `language` that isn't a language tag.
