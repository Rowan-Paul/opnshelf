# ADR 0064: Account deletion holds writes and keeps the account while something is refused

Status: Accepted. Extends ADR 0013 (Blog Mirrors) and ADR 0048 (private data).

Deleting an account with its PDS data can take hours: a PDS limits deletes, and
the worker yields between batches. The first version walked the collections once,
in a fixed order, and then removed the local account. Three things went wrong.

- Reviews were deleted before their Blog Mirrors. Ingestion then removed the local
  Review, which held the only pointer to the mirror, and the document stayed online.
- A record written after its step had finished stayed, while the job reported
  success.
- One record the PDS refused to delete stopped the job, and every retry stopped at
  the same record. Nothing after it was ever deleted.

## Decision

**Mirrors go first, from the live pointer.** The first step deletes the mirror of
every Review that has one, then clears the pointer. A Review keeps its record while
its pointer is set, so a crash, a refusal or a retry never loses it. The job stores
no list of mirrors: a stored list would miss a Review created later, and could name
a document that the User has since abandoned by selecting another Publication. A
document whose `site` is not the selected Publication is such an abandoned mirror.
It stays, and only its pointer is cleared. With no Publication selected, the
pointers are still managed (ADR 0013), so those mirrors are deleted.

**The account's own writes stop.** While a deletion job is active, every
authenticated request that can change something answers 409. Signing out, removing a
device and the deletion request itself stay allowed. Background writers use the same
gate. A write registers before it checks for a job, and the job starts only when no
registered write is left. Registration is in memory, so it covers one backend
process.

**The job looks again before it finishes.** After the last step it lists every
collection and private Space once more, and goes back for what it finds. After ten
extra passes it fails instead of racing an app that keeps writing. A job that
crashed after this check repeats it, unless the sessions were already revoked.

**A refused record is skipped, remembered and reported.** The rest is still
deleted. The job then fails, names the public records, counts the private ones, and
keeps the local account, because that holds the pointers a retry needs. Refused
records never count as deleted. A refused batch says nothing about one record, so it
is split until single deletes do. No answer, a 502, 503 or 504, a rate limit or an
expired session is not a refusal. A 500 is one: a PDS that fails on one broken
record does so every time. Twenty refusals in a row end that step, so a PDS that refuses everything
is not asked thousands of times.

**The session answer says that a deletion runs.** `/auth/me` carries the account's
latest deletion job. The Web App covers the page with the deletion dialog in the same
render that shows the account, on every device, and nobody else waits for a separate
check. The cover is there to explain what happens; the backend is what stops writes.
So when the state is unknown, because the API could not read it or is older and leaves
the field out, Web asks separately and the page stays usable meanwhile. The Mobile
App still makes the separate check before it shows the account.

## Considered options

- **Save mirror keys in the job.** Rejected for the two reasons above.
- **Finish and only mention what was refused.** Rejected: the pointers go with the
  local account, and nobody could try again.
- **Hold the account lock for the whole deletion.** Rejected: it blocks a database
  connection for hours, and other apps do not take it.
- **Register writes in PostgreSQL**, so that several processes see them. Rejected for
  now: Opnshelf runs one backend, and the final check covers the overlap of a deploy.
- **Cover the page until a separate check answers.** Rejected for Web: every page load
  of every signed-in User went blank for one more request, and one failed request
  blocked the whole site for a healthy account.

## What remains

- Another app can write between the final check and the removal of the local account,
  or after it. Opnshelf cannot prevent that.
- If another app deletes a Review record before the first step has reached its
  mirror, ingestion drops the pointer and the document stays.
- During a deploy, a write in the old process can outlast the final check in the new
  one.
- After a crash between revoking the sessions and removing the local account, the
  job cannot reach the PDS any more. It finishes without repeating the check.
- An app that keeps adding at least 20 private or 200 public records per worker turn
  (about two seconds) keeps the job busy before it reaches the final check, so the
  limit on extra passes does not apply. The job cannot tell this from a large
  account, and a limit there would fail real deletions. PDS write limits normally
  stop such an app first.
- A failed job lets the account write again. A retry starts a new job, which lists
  everything again.
