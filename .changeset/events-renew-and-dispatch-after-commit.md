---
"@tatara/events": patch
---

A running delivery's claim is renewed while its subscriber runs (`EventStore.renewDelivery`, implemented by the Drizzle and memory stores), so a handler slower than `staleClaimMs` is no longer retried while it still runs. Without jobs, the relay dispatches after its transaction commits instead of running subscribers inside it. The retry sweep no longer looks for `pending` deliveries, which nothing creates.
