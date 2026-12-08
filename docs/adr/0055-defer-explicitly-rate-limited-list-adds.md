# ADR 0055: Defer explicitly rate-limited List adds

Status: Proposed. The PR wires the retry offer and queue to Web and Mobile.
The rollout and staging checks are not part of this PR.

## Context

A User can hit a repository write limit while adding an item to a List or
logging a Watch. The application now explains the limit, but the User has to
remember to try again. A socket disconnect is different: the upstream record
may already exist even though the client got an error. Repeating an add with a
fresh key can create a second record.

## Proposal

1. **Start with single-item List adds.** A foreground write explicitly
   rejected by the PDS responds with HTTP 429, the application code
   `PDS_WRITE_RATE_LIMITED`, and a normalized `Retry-After` delay. This is
   not an acknowledgement that a write is queued. Other 429s, socket
   failures, 5xx responses and partially completed bulk operations do not
   enter the retry flow.
2. **Ask before deferring.** Offer “Try later” on Web and Mobile. Only show
   “Pending” after the server acknowledges persisting the intent. Pending
   remains distinct from saved and is cancellable from either client.
3. **Keep the intent scoped and current.** Use a durable, bounded queue keyed
   by the account, stable List identity and normalized media membership.
   A newer removal or cancellation supersedes an unclaimed add. Before
   execution, recheck account and List existence, membership, permissions
   and the original privacy destination. Do not silently publish an item
   after a privacy move. Cancel outstanding offers and queued jobs when the
   privacy change is accepted, not when routine sync updates the List. Use the
   existing account lock around state checks
   and the write, never around a cooldown. Re-authentication, expiry or an
   unrecoverable conflict ends automatic attempts with a visible outcome.
4. **Do not invent another record on retry.** Persist the intended record
   key before the first deferred write. A subsequent explicit 429 can
   reschedule the same intent no earlier than the indicated delay. If the
   connection drops, stop auto-replay and surface an unconfirmed outcome.
   Any later read-back recovery must verify the exact key against the intended
   membership before confirming or reconciling the application index. An
   explicit removal checks that key, deletes only a matching record, and
   keeps the outcome unconfirmed if the repository cannot confirm removal.
5. **Leave Watch actions, bulk Watches and private Lists unchanged at first.**
   The current bulk contract in [ADR 0009](0009-bulk-watch-best-effort-batch-sync.md)
   stands. Individual Watches need separate rules for Watch date and identity;
   private Lists need explicit destination and privacy migration tests. Deferred
   work must not take capacity reserved for foreground requests.

## Gates for enabling the queue

Prove 429 → persisted pending → cooldown → confirmed add using a fixture.
Cover restart recovery; repeated taps; add then remove; cancellation racing
a claim; deleted or private Lists; expired session; a second 429; and a
committed write whose response is dropped. Verify no premature retry, no
second remote key, and no pending item shown as saved on Web or Mobile.
Use fixtures, not production posts or repository writes.
