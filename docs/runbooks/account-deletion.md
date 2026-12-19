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
