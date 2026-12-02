# @tatara/delete-guards

A module vetoes deleting another module's records without that module importing it. Part of
[tatara](https://github.com/mohammed-bageri/tatara); `tatara add delete-guards` wires it and
`tatara make delete-guard <resource> --module <module>` adds one.

```ts
// src/modules/performance/delete-guards/employee.ts (listed by `tatara sync` through tatara.json `registries`)
export const guard = defineDeleteGuard("employee", async (id, { executor }) =>
	(await hasSubmittedReviews(executor, id)) ? "performance.submitted_review" : null,
	{ name: "performance.employee" },
);

// in the deleting service, inside its transaction
await assertDeletable("employee", ids, { executor: tx, orgId });
```

`assertDeletable` throws `DeleteBlockedError`: 409 `DELETE_BLOCKED` with
`details.refusals: [{ resource, id, guard, code, message }]`, every guard's reasons at once.
A guard returns `null`, a code, `{ code, message }`, or a list of them.
