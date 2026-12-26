# Account deletion

A User can delete only the local account, or also the Opnshelf records on their PDS.
The second runs as an `account_deletion` row in `BackgroundJob`. The reasons behind
the behavior are in [ADR 0064](../adr/0064-account-deletion-holds-writes-and-keeps-what-is-refused.md).

## What the job does

1. Waits for writes of this account that were already running. New ones answer 409
   until the job ends.
2. Deletes private records and the retired Settings Space.
3. Deletes the managed Blog Mirrors (`review_mirrors`), then the public collections,
   and the profile last. A Review stays while its mirror is still there.
4. Lists everything again and goes back for records that appeared meanwhile, at most
   ten times.
5. Removes the local account and reports `completed` in one transaction.

It yields after 200 public deletes and waits out a PDS rate limit. The row stores the
next run time, step, progress and refused records, so a restart resumes it. A job
left in `running` by a crash is picked up again after five minutes.

A job that stays active for days without failing or finishing can have an app writing
faster than it deletes. Have the User disconnect that app; the job then goes on.

## A failed job

The local account still exists, and the User can write and try again from Settings.
A retry is a new job that lists everything again. `lastError` says what happened:

| Message | Meaning |
| --- | --- |
| Your data store refused to delete … | The PDS answered an error for those records. Other records were deleted, except a Review whose Blog Mirror remains, and what was left in a collection or Space after 20 refusals in a row ("at least"). `data.refused` holds the keys, also of private records: do not copy those into tickets or logs. |
| Records kept appearing … | Another app writes faster than the job finishes. |
| Your data store kept rate limiting … | Seven rate limits in a row without a successful delete. |
| Anything else | No usable answer, an unavailable PDS or an expired session. The job stopped where it was. |

A refused Blog Mirror usually means that the User removed the blog permission.
They have to connect it again, with the **same** Publication: selecting another one
abandons the old documents, and Opnshelf then leaves them alone.

Never clear `Review.blogDocumentUri` by hand to get a job through. It is the only
pointer to the document.

## What can still stay behind

- Records that another app writes during or after the final check. A restarted job
  repeats the check, unless the crash came after the sessions were revoked.
- The mirror of a Review that another app deleted before the job reached it.
- Mirrors in a Publication that is no longer selected. That is intended (ADR 0013).

## Deploying and rolling back

Inspect active `account_deletion` jobs, including `waiting_retry`, before deploying
or rolling back across a change to this job. Let them drain, or keep a compatible
worker responsible for them. Do not clear the retry deadline to force a drain.

- **Deploying the ADR 0064 worker:** a job from the older worker resumes. If it was
  already past its `reviews` step, ingestion may have removed the pointers, and those
  blog documents have to be deleted by the User.
- **Rolling back to a worker from before ADR 0064:** it ignores `refused`, and can
  report success after another attempt at the same record. It restarts a job that is
  in `review_mirrors` from the first step, and deletes Reviews before their mirrors.
- **Rolling back to a worker from before the rate-limit change:** it marks a new PDS
  429 as a terminal failure.

If an older worker already marked a job failed, a compatible worker does not restart
it. The User can retry in Settings.
