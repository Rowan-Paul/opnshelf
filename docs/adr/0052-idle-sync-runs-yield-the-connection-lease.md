# ADR 0052: Idle sync runs yield the connection lease

Status: Accepted.

Every sync run holds the connection lease from start to finish (ADR 0049, ADR 0051). Pausing, resuming, disconnecting and resolving a Needs attention item need the same lease. On 2026-11-03, production Popfeed users repeatedly got HTTP 409 `SYNC_BUSY` for these requests because the lease was almost never free:

- A successful run always scheduled the next one five seconds later, even when nothing had changed, so an active connection was run every five to ten seconds indefinitely.
- A failed transfer keeps its pending intent so Sync can finish it later. It was retried on every run, and a pending transfer forces a full remote read, so one stuck item caused a full repository read under the lease every few seconds.
- A Popfeed run read the whole repository again for the check before each write, inside the writer and for the confirmation, about three full reads per write.

## Decision

- A run that transferred nothing and left nothing waiting schedules the next run two minutes later. A run that transferred something, or yielded with work remaining, keeps the five-second follow-up. Changes made in Opnshelf or on the service can therefore take up to two minutes longer to sync; the operator accepted that delay. Sync now and resolving an item still schedule a run immediately.
- A failed transfer whose issue is still open is retried automatically once five minutes have passed since it last changed, instead of on every run. Retry in Needs attention clears the issue, so it is attempted on the next run.
- The Popfeed adapter reuses a consistent repository read within one run while the PDS commit revision is unchanged. Every write advances the revision, so a write is still confirmed by a fresh read, and a read whose revision changed while it was taken is never reused.

Clients also retry `SYNC_BUSY` responses for these requests (#695), so a request that still meets a run waits for it instead of failing.

## Considered alternatives

- **Queue User actions** as intents the worker applies between entries, so they never need the lease. Rejected for now: it changes the guarantee that a held lease freezes the connection, which the persisted tests rely on, for a gain the shorter busy window mostly provides.
- **Wait for the lease on the server**: retry the claim inside the request. Rejected: it ties up request handlers for the length of a run, and the clients already retry.
- **Release the lease when the process shuts down.** Not done: the application does not enable Nest shutdown hooks, and releasing a lease while the old process may still be writing during an overlapping deploy would break exclusivity. A stale lease expires within two minutes.

## Consequences

Idle connections cost one short run every two minutes instead of every five seconds, and Popfeed write batches read the repository about once per write instead of three times. A transient failure stays visible in Needs attention for up to five minutes before it heals on its own.

## PDS throttling extension (2026-11-11)

Sync PDS requests share a per-account queue in each server process, including
repository reads, authenticated writes and session restoration. Requests start
at least 1.1 seconds apart. This increases the connection's busy window during
catch-up; the existing batch bounds and lease heartbeat remain in effect.
Protecting the account's repository budget takes priority over catch-up speed.
Multiple server processes would need a shared limiter to enforce one budget.

Reserve half of Bluesky's documented write-point allowances for other account
activity: Sync spends at most 2,500 points in a rolling hour and 17,500 in a
rolling day. Charge creates and puts conservatively at three points, deletes at
one, and each record in applyWrites separately. Count attempted writes even when
the response fails because their outcome may be uncertain. Exhausting the local
budget yields the run until sufficient points expire instead of sleeping under
the lease. These conservative defaults do not assert that every PDS has the same
limits. See [Bluesky's limits](https://bsky.network/docs/rate-limits/).

Rate limits stop queued requests and the entire run. Honor Retry-After as seconds
or an HTTP date, defaulting to five minutes when absent or invalid. The cooldown
also honors RateLimit-Reset and starts proactively when a successful response
reports RateLimit-Remaining of zero. Use the later reset when both headers exist.
The cooldown also applies to subsequent runs in the same process. OAuth discovery rate limits
and server failures remain temporary failures, not a reason to reconnect.

Unlike an item-specific transfer failure, a temporary PDS outage stops the run
without marking individual items in Needs attention. Keep pending intents and
report the failure on the connection; retry at the provider's requested time,
defaulting to one minute for server failures. The adapters translate these into
typed integration failures; the shared core does not interpret HTTP errors from
an arbitrary service. Other item-specific failures retain the five-minute Needs
attention behavior above.

## Interactive contention extension (2026-11-14)

A User request rejected with `SYNC_BUSY` now asks the active run in the same
provider service to yield. The run finishes its current snapshot, discovery
write or transfer, then ends at a checkpoint and releases its connection lease.
It schedules a follow-up five seconds later, leaving the existing two-second
client retry a chance to claim the lease. Completed changes and pending intents
remain persisted. Buffered discovery candidates are flushed before yielding.
A yield does not set a run error, mark success or require reconnection.

This does not queue User actions or release the lease while a run continues:
the HTTP request still receives `SYNC_BUSY` and must retry. Popfeed repository reads check between pages and collections, without caching
a partial snapshot. In-flight I/O and atomic transfers are allowed to finish;
a single slow operation can still delay the checkpoint. Progress counts retain
the last completed run’s estimate until a later run recomputes them; a yield
does not claim that catch-up finished.
The signal is local to the provider service in the single backend process,
matching the request limiter's deployment assumption. Multiple backend processes
would need a shared yield signal in addition to shared rate limiting.

## Every adapter yields and reports outages (2026-11-17)

Only the Popfeed adapter honoured the yield checkpoint, so a long Trakt history
read kept returning `SYNC_BUSY` to User actions. Trakt now checks between
history and Rating pages and between record kinds; Bingers checks between feed
pages. A read that stops keeps nothing: the Bingers feed is saved only when a
read completes. Trakt List and content reads are not interrupted mid-kind,
because their per-List error handling would report a yield as an unreadable List.

Trakt and Bingers also reported every failed request alike, and timeouts and
network errors were untyped, so an outage during a transfer marked that item in
Needs attention. All adapters now share one fetch helper: timeouts, network
failures, unreadable bodies and 408/5xx responses are a provider outage that
stops the run, matching the PDS behavior above. Authenticated repository
requests and session restoration time out after thirty seconds for the same
reason.

## Unchanged Trakt history is not read again (2026-12-26)

Every fifteen minutes Trakt Sync read the complete Watch history, at 1.1 seconds
per page of 100, even when nothing had changed. A history of 60,000 Watches holds
the lease for about eleven minutes, and connections run one at a time, so every
other Trakt User waited for it.

A refresh now keeps the saved Watches when Trakt's own signals say they are
unchanged. The evidence differs per record type:

- **Watches: reused.** Trakt's API contract says to
  [compare the activity dates before syncing](https://github.com/trakt/trakt-api/blob/master/projects/api/src/contracts/sync/index.ts)
  to avoid fetching data that has not changed. Asked how to detect removed plays, a
  Trakt maintainer [answered with `episodes.watched_at`](https://github.com/trakt/trakt-api/discussions/411).
  The contract has no request that edits a play; dates change by removing and adding
  one, and a rewatch is an added play. Because no page states the removal rule for
  movies or for edits made on Trakt's own site, the refresh also compares the total,
  the newest page and a rotating part of the older pages.
- **Ratings, Lists, watchlist, Favorites, Notes, Library Items, Reviews: always read.**
  Trakt confirms that watchlist and Favorites additions and removals move their
  dates ([#1038](https://github.com/trakt/trakt-api/issues/1038)), but not note or
  order changes, which Sync also transfers. For the other types nothing is documented
  about removals or edits.

A reused history can still miss a change Trakt did not report, so it may only
import a Trakt Watch that never had an Opnshelf copy. Sending a Watch to Trakt,
linking a Watch the User added, restoring a Watch the User deleted, and changing or
deleting an existing Watch on either side need a complete read: before a write to
Trakt in the same run, otherwise at most fifteen minutes old, as before. Without
one the run stops and the next run reads everything. A complete read also happens
at least daily and after anything that leaves the saved state in doubt; the
[runbook](../runbooks/trakt-sync.md#unchanged-watch-history-december-26) lists the
cases.

Each refresh compares a twentieth of the older pages, so all of them are compared
about every six hours. One differing page makes the same refresh read everything.
Besides the newest page, that is 30 requests per refresh for 60,000 Watches, about
33 seconds, and one for 101 to 2,100 Watches. Comparing every page
each time would bring back the eleven-minute read.

The proof is stored in the existing provider-owned `remoteFeed` column. A change
that Trakt does not report, on a Watch outside the newest page and without changing
the total, can take about six hours to arrive instead of fifteen minutes, and never
more than a day.

## A run with nothing to do is not repeated (2026-12-26)

An idle run still read every Watch, Rating and link of the account every two
minutes to conclude that nothing had changed. For an account with 95,000 records
that is about 299,000 rows and four seconds of CPU, during which other requests
wait.

After a run that transferred nothing and left nothing waiting, the next run first
asks PostgreSQL for a signature of what it would read. When it equals the previous
one, the run only records its success and schedules the next. The signature is the
count and the sum of a 64-bit hash of `id` and `xmin` over the account's Watches,
Ratings and links, together with the connection's settings, the owner's row and
any privacy change or account deletion.

- `xmin` is the ID of the transaction that wrote a row version. A count with the
  latest `updatedAt` was rejected: it misses an edit that leaves `updatedAt` alone,
  one committed after a later edit, and a replacement carrying an older timestamp.
  Freezing keeps `xmin`, and row locks do not touch it. If maintenance ever
  changed it, the result would be a complete run, not a missed edit.
- The signature is taken before the reads it stands for. An edit during a run, or
  one still uncommitted, therefore differs next time.
- A skip never replaces a remote read: it is only allowed while the last one is less
  than fifteen minutes old. The run after a skip follows two minutes later, so an
  idle connection has a complete run about every seventeen minutes at most, plus
  any time it waits for other connections. That bounds the effect of a hash
  collision (about 1 in 2^64 per change) and of transaction ID reuse. Skipped
  runs do not delay finding an edit that Trakt does not report: refreshes come as
  often as before, and only a refresh moves on to the next older history pages.
- Only connections that sync nothing but Watches and Ratings qualify. Lists, the
  watchlist, Favorites, Notes, Library Items and Reviews are read from the User's
  repository, which the signature does not cover. An item in Needs attention, an
  ignored item, an unfinished transfer, an error or an expired lease also means a
  complete run, as does failing to compute the signature.

Signatures live in the memory of the process and are dropped after fifteen
minutes. A restart costs one complete run per connection. Two processes during a
deploy can both hold one: whatever either of them writes changes the signature or
`remoteReadAt`, so the other notices. A Trakt run that takes over an expired lease
clears `remoteReadAt` before it can yield, for the same reason. An expired
provider login can look healthy, with a recent last-synced time, for those
seventeen minutes instead of two.
