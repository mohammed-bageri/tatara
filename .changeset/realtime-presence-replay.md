---
"@tatara/realtime": minor
---

`leaveChannel` (from any process, through Redis), `server()`, per-channel presence (`presence: true`: join/leave events, `presence()` lists members across processes), opt-in replay of missed events after a reconnect (`replay: true`, `subscribe { channel, since }`), and `recheck(scope)` / `recheckIntervalMs` to drop subscriptions whose access was revoked before the socket expires. A server-side leave now also forgets the subscription, so subscribing again rejoins.
