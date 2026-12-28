# ADR 0047: Watch privacy uses authoritative repository sync

Update: [ADR 0048](0048-privacy-alpha-uses-reference-spaces.md) supersedes the
Settings experiment and conditional-private-deletion release requirements.
The text below records the earlier decision.

Status: partially superseded by ADR 0048; see its Privacy Alpha decisions.
The remaining category boundaries and authoritative-sync design still apply.

Once an account starts its first Watch Privacy Migration, Opnshelf reads its
Watch projection directly from its selected repository, including after returning
to Public. Tab can deliver delayed public creates and deletes from before or
during a migration; switching back to Tab would let those events overwrite a
verified projection. Accounts that have never changed Watch privacy continue to
use Tab. A locked User row makes the handover atomic with public ingestion.

Direct sync trades immediate external-event updates for correctness across
repository changes. A background worker attempts eligible accounts at intervals
of at least 60 seconds; Settings also offers manual sync. Each migration batch
allows another account's sync to run. Private accounts without Watch access wait
for reconnection, while their visibility remains Private. Successful sync time
is separate from attempt time and errors.

Polling update (2026-12-28): waiting for reconnection means that the worker does
not try the account. It polls Watches, Library, Notes and Lists only for accounts
with a live OAuth session. Signing in makes the account eligible again; it then
takes its turn, at the usual interval of at least 60 seconds. It used to try a
signed-out account every minute, and that failure ended the worker's tick for
every other account.

Locking update for #736 (2026-11-11): interactive writes, background work,
migration and account deletion retain a PostgreSQL session advisory barrier
(namespace 252). Watch writes take it shared and serialize on the Watch mutex
(253). Watch privacy migration and account deletion take the barrier exclusively.
Content privacy background jobs take it shared with a separate content mutex
(254), so Library, Notes and List polling or migration cannot block Watch writes.
Interactive content writes take the same shared barrier and content mutex, so
they exclude content background reconciliation. Content jobs remain serialized
with each other.

Watch polling holds the shared barrier throughout remote reads and catalogue
preparation, but takes the Watch mutex only to capture the local fingerprint
and later index/reconcile. Before applying the repository snapshot, it compares
that fingerprint again under the mutex. Every shared Watch write-mutex
acquisition also advances a durable per-account generation before its callback,
including scoped reads. Sync allows only its own final acquisition between
capture and reconciliation. Other acquisitions discard the stale snapshot,
even if a Watch was created and deleted and the rows match again. The row
fingerprint remains a second check on local projection changes. Manual sync
also yields promptly; background polling retries at its existing interval of
at least 60 seconds. Continuous Watch changes may postpone a successful sync.

Locking update for #764 (2026-11-16): integration sync (Trakt, Popfeed) reads
its local snapshot under the shared barrier. The read pages through List and
content repositories and held the barrier exclusively for over 20 seconds, so
an interactive Watch write timed out with a busy conflict. The shared barrier
still excludes a Watch privacy change and account deletion, and each transfer
re-checks the local snapshot under the Watch mutex. Only an inbound transfer,
which writes a Watch, still takes the barrier exclusively.

The dedicated lock pool remains separate from Prisma's pool; the 2026-12-26
update below sets its size. Background operations share a process-local
admission limit of one checked-out connection. Admission is released on both
connection and callback failures.
Interactive Watch writes queue per account in each server process before checking
out a connection. PostgreSQL still enforces the same barrier and mutex across
replicas; an occupied mutex releases the connection between attempts. The
foreground admission budget is 30 seconds from arrival, with up to eight
waiters per account and 64 foreground operations per process, including active writes. Individual pool and query waits remain
bounded to five seconds, and pool waiters to 16. Background work fails promptly
on contention. Admission can retry only known pre-write contention, never a
Watch callback or a write with an unknown outcome.
Network verification runs before the short final database transaction, which
commits visibility, local reconciliation and recovery cleanup together.

Locking update (2026-12-26): a lock connection stays checked out for the whole
PDS request, so with two connections two accounts on a slow PDS made every other
account wait for them, and one account adding several titles to a List took both.

- The lock pool has five connections instead of two. Background work stays
  limited to one of them; the limit no longer grows with the pool.
- Interactive List, Library and Note writes queue per account in the server
  process before checking out a connection, as Watch writes already did, with
  the same 30-second budget and up to 17 waiters per account. Watches and
  content have separate queues because their mutexes are separate: one account
  holds at most one connection for each. Background work yields to a queued
  write, which PostgreSQL cannot see.
- An interactive content write that reaches PostgreSQL still waits there, for at
  most 4.5 seconds, and is then refused. At that point the lock can be held
  by background work, a privacy change, account deletion or another replica, but
  not by another content write in the same process. Polling could keep losing to
  a privacy move that runs batch after batch.
- Lock connections set `lock_timeout` just below the client's query timeout.
  PostgreSQL does not notice that a client abandoned a blocked lock and kept its
  connection open until the lock was granted, so the pool size was not the real
  maximum.

Connection budget per backend process: Prisma 3 plus locks 5, so 8 (was 5). While
a deploy overlaps two processes run: 16 (was 10, plus abandoned waits). Idle
connections close after ten seconds, so the extra ones exist only while accounts
write at the same time. Check this against `max_connections` minus what the other
clients of the same PostgreSQL server use before raising it again.

We rejected holding many accounts' locks on one shared connection. Losing that
connection would abort every write in progress instead of one, and PostgreSQL
grants one session both the shared and the exclusive barrier, so writes and a
privacy move in the same process would no longer exclude each other. We also
rejected reserving a connection for accounts on a fast PDS: a write only proves
slow after it has started. Five accounts on a slow PDS at the same moment can
still make others wait.

Both migration directions require the PDS capability
`deleteRecord.swapRecord.v1`, so an account cannot enter a private repository it
cannot safely leave. The companion Tranquil change must be deployed before
production use. No flag bypasses this safety check.

An explicit Watch-access disconnect requires Public Watches. Declining consent
during sign-in may still remove the effective grant: Opnshelf cannot require a
user to grant permission. That leaves Private Watches private and asks the owner
to reconnect before private edits or sync.
