# ADR 0061: Achievement unlocks are stored once

Status: Accepted

Progress towards an Achievement is calculated from a User's current Watches,
Reviews and Ratings. Reaching a tier creates one unlock row in Postgres, which
stays when the data behind it is later removed. The
[product brief](../prd/achievements.md) describes the feature.

An earlier draft calculated everything on read and stored nothing. That cannot show
an unlock date or announce an unlock exactly once, and both are what separate an
achievement from a statistic.

## Decision

- An unlock is unique per User, Achievement and tier. It has an optional unlock date
  and records when it was handed to a client to announce. Repeated or simultaneous
  checks cannot create a second one or announce it twice.
- Opnshelf checks for unlocks after the User logs or changes something in a client,
  and when a signed-in client opens. Repository ingestion, Integrations and
  Letterboxd Transfer get no hooks of their own: the next check includes their
  records.
- The first check for a User who already has history stores the reached tiers without
  a date. No date is estimated for them. `User.achievementsStartedAt` marks that this
  has happened; accounts created after the migration start with it set.
- Unlocks are never written to the User's PDS.
- Unlocks for Watch-based Achievements, with their dates, follow Shelf visibility.
  The rows are deleted with the account.

## Consequences

- The feature needs a database migration.
- Removing data does not take an unlock away, so progress can be lower than an
  unlocked tier. A mistaken bulk add can unlock tiers permanently.
- The date is when Opnshelf noticed the unlock. After a sync that can be later than
  the Watch that caused it.
- Others see a new unlock only after the owner's next check.
- Raising a threshold does not remove unlocks. Lowering one grants it at the next
  check.
- Unlocks exist only in Opnshelf's database and cannot be rebuilt from the PDS with
  their dates.

## Considered alternatives

- **Calculate everything on read.** No migration, but no dates and no reliable unlock
  moment.
- **Store unlocks but hide them when the data drops below the tier.** Corrects
  mistakes, but takes back something the User has won.
- **Check inside every write path.** Gives earlier dates for synced records, at the
  cost of a hook in every ingestion and sync path.
- **Write unlocks to the PDS.** Portable, but public records would disclose activity
  from a Private Shelf.
