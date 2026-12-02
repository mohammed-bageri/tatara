---
"@tatara/http": minor
---

`createApp({ trustProxy })` makes `clientIp(c)` (no options) follow the app's trusted hops or proxy header, and adds `ip` to the request log. `requireOriginSecret({ secret })` refuses requests without the edge's secret header (timing-safe; several secrets while rotating; no-op unset). `redactSecretPaths(["/api/invitations/:code"])` for `redactPath` in logs and traces. `idempotency({ store, scope })` replays responses per Idempotency-Key and caller (409 in flight, 422 for another body, 5xx not kept, store keys hashed, large or streamed responses not kept). `jsonWithEtag(c, data, { version })`, `weakEtag`, `etagMatches` for 304s.
