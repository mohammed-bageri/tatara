---
"@tatara/cli": minor
"create-tatara": minor
---

`tatara make resource` (and the `projects` example) in apps with organizations now scope every row to the caller's org: an `orgId` column with an index, every query filtered by it, routes passing the org `requireOrg()` resolved (also without the authz add-on), and a generated test that another org gets 404. Before, any org member could list, read, update and delete every org's rows. Route summaries read "an invoice", not "a invoice".
