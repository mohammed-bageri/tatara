# @tatara/jobs

Part of [tatara](https://github.com/mohammed-bageri/tatara).

## Unique keys, cancel and timeouts

```ts
// one sync per org while one waits or runs, and for a minute after it succeeded
const id = await jobs.enqueue("billing.sync", { orgId }, { unique: { key: orgId, ttlMs: 60_000 } });
await jobs.cancel(id); // true when it was waiting or running

export default defineConsumer({
	topic: "billing.sync",
	timeoutMs: 30_000, // ctx.signal aborts; the attempt fails with JobTimeoutError and retries
	async handle(data, { signal }) {
		await fetch(url, { signal });
	},
	// …
});
```

- **Unique keys** are scoped to the topic. A second `enqueue` with the key returns the holder's id
  and stores nothing while the holder waits, runs or retries, and for `ttlMs` (default 0) after it
  succeeded. A job that dies or is cancelled frees its key at once.
- **`cancel(jobId)`** removes a waiting job (first run or a scheduled retry) and returns true; a
  running job's `ctx.signal` aborts, and it is not retried or dead-lettered. False when the job
  isn't waiting or running (done, dead, unknown).
- **`timeoutMs`** on a consumer bounds one attempt. Handlers should pass `ctx.signal` on: one that
  ignores it keeps running while its retry is scheduled.

| Driver | unique keys | cancel |
|---|---|---|
| inline | in memory | waiting: removed; running: signal aborts at once |
| postgres | `tatara.job_keys`, taken in the caller's transaction with `executor` (a rollback frees it) | waiting: row deleted; running: aborts at once in the process that called `cancel`, elsewhere at the worker's next claim renewal (`visibilityMs / 3`) |
| bullmq | a Redis key per topic and key | waiting: BullMQ job removed; running: aborts at once in the process that called `cancel`; in another process it finishes its attempt but isn't retried |
| kafka | not supported (`UnsupportedJobFeatureError`) | not supported: a message can't be taken back off a topic |

Timeouts work on every driver. Custom drivers add `sendUnique` and `cancel` to `JobDriver`; without
them `enqueue(…, { unique })` and `cancel` throw `UnsupportedJobFeatureError`.
