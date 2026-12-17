---
"@tatara/core": minor
---

Add `loggerDestination(env)` and `loggerOptions({ prettyStream: true })`: development logs are pretty-printed on stderr in-process instead of by a worker transport, so the app loads under bundlers such as Hono CLI and stdout stays clean for tools. Production and test logging are unchanged.
