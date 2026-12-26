# Account deletion worker rollback

A queued deletion can yield after a batch or wait for a PDS rate-limit window.
The job stores the next run time, step, and progress so a compatible worker
can resume it. A worker from before the rate-limit change can read that state
but will mark a new PDS 429 as a terminal failure.

Before rolling back across this change, inspect active `account_deletion` jobs
(including `waiting_retry`). Let them drain or keep a compatible worker
responsible for them. Do not clear the retry deadline to force a drain. If an
older worker already marked a job failed, redeploying a compatible worker
does not silently restart it. The user can retry in Settings after the PDS
allows writes again.

## Records the PDS refuses to delete

The worker deletes PDS records in batches of up to 200. When a batch fails it
retries in smaller parts, down to one record. It steps over a single record the
PDS refuses to delete, finishes the rest, and tries that record again in the
`profile` step. If the PDS still refuses, the job fails, `lastError` names the
record, and the profile record and local account stay. The job fails at once
when the PDS refuses 20 records in one worker tick, or stops answering.

A worker from before batches does not look again in the `profile` step. If it
takes over a job that has already stepped over a refused record, it completes
the deletion and leaves that record on the PDS. Before rolling back across this
change, let active `account_deletion` jobs drain.
