# ADR 0056: Letterboxd Transfer is a one-time upload, not an Integration

Status: Accepted (issue #737).

Letterboxd grants API access selectively, so an **Integration** on the shared
sync core (ADR 0051) is not available. A User can still export their account as
a ZIP of CSV files. Opnshelf reads that export once. This does not reverse
ADR 0050: the Trakt Import was removed because Trakt Sync replaced it, and none
of its machinery is restored here.

## Decision

A **Letterboxd Transfer** has four states: the films in the upload are matched,
the User sees a preview, they confirm, and a background worker writes ordinary
Opnshelf records. It keeps no link to Letterboxd afterwards. Nothing is written
to the User's repository before they confirm.

**The export is read on the server.** Web and Mobile upload the ZIP unchanged,
so there is one parser. Its schema is the one observed in a real export, recorded
in [`docs/letterboxd-transfer.md`](../letterboxd-transfer.md). A file whose
columns differ is reported as unread. `profile.csv` holds an email address and
is never decompressed.

**Films are matched by title and year.** The export carries no TMDB or IMDb
identifier, only a `boxd.it` link. Resolving those links would mean fetching
Letterboxd pages for every film, which the access policy that rules out the API
also rules out. A film is matched automatically only when exactly one TMDB movie
has that title in that year, or one year either side. Every other film waits for
the User to choose, before or after the transfer runs.

**Overlapping files have one owner each.**

| Record | Source | Rule |
| --- | --- | --- |
| Dated Watch | `diary.csv` | One per diary entry, on its `Watched Date`. Rewatches are separate entries. The `Rewatch` marker adds nothing. |
| Watch with No date | `watched.csv` | Only for a film with no diary entry in this transfer, and only when the Shelf has no Watch for it. |
| Rating | `ratings.csv` | The film's current Rating. The Rating on a diary entry is ignored: Opnshelf has one Rating per title. |
| Review | `reviews.csv` | One per row. It never creates a Watch; the diary entry with the same link does. |
| watchlist | `watchlist.csv` | Added to the default watchlist. |
| List | `lists/*.csv` | Created, or merged into a List of the User's with the same name. |

A diary date has no time. It is stored as noon on that day in the User's
timezone, the convention Integrations already use for date-only Watches.

**A row can never become two records.** Each Watch and Review gets a record key
derived from the User and Letterboxd's own link for the row. A retry, a restart
or a second upload writes the same key, and a key that already exists is left
alone, so a Watch whose date the User corrected later is not overwritten. In
addition, a diary entry is skipped when the Shelf already has a Watch for that
film on that date, counted per Watch so two viewings on one day stay two. The
record is created at that key and never replaced: one already there is read
back and indexed, as ADR 0042 requires of recovery.

**A confirmation names the transfer it is for.** The go-ahead carries the id of
the previewed upload and only moves a transfer that is still `ready`, so a
preview left open on one device cannot publish an export uploaded from another.
A Rating is compared with Opnshelf once more when it is written, and "use
Letterboxd for all" covers only the conflicts that were on screen.

**Existing records win.** A missing row never deletes anything. A Rating that
differs from the Opnshelf Rating is kept unless the User chooses the Letterboxd
one, per film or for all. A Review with identical text is skipped.

**Deleted content is opt-in.** The export's `deleted/` folder is left out unless
the User turns it on. `orphaned/` entries have no film and are reported, not
transferred.

**Publication is stated, and incidental publication is off.** The confirmation
says what becomes public: Ratings and Reviews always, Watches and Lists according
to the User's Privacy settings. Transferred Reviews are written with the blog
mirror disabled and no Bluesky Cross-post. They are dated as on Letterboxd so
they do not flood today's Activity, and never in the future: Letterboxd dates
its log on New Zealand time. The export has no spoiler marker, so the User
decides once whether all transferred Reviews carry the Spoiler Flag. A Review is
titled after its film, because Letterboxd Reviews have no title and Opnshelf
titles sit outside the Spoiler Shield.

**Writes share the repository budget.** The worker uses the Integrations' PDS
session, so it is paced and counted against the same hourly and daily write
allowances (ADR 0051). When the budget runs out it waits and resumes; a large
account takes hours. Progress and the result are stored per row, so the result
stays until the User clears it or uploads again. Those rows hold the export's
contents, Review text included; they are private, never published, and deleted
with the account.

## Considered alternatives

- **Parse the ZIP on each client.** Rejected: two parsers for an undocumented
  format, and the preview needs the User's existing records anyway.
- **An adapter on the sync core.** Rejected: the core is built around a remote
  that can be read again. A file cannot, and links to a source that never
  changes would be dead state.
- **Resolve `boxd.it` links for exact identifiers.** Rejected for the reason
  above; revisit if Letterboxd grants API access (a separate, ongoing scope).
- **Fuzzy matching.** Rejected: a wrong film written to a public repository is
  worse than a film the User has to pick.

## Consequences

- Shows are not transferred. Letterboxd lists some limited series as films;
  Opnshelf tracks those by episode, so they stay unmatched.
- Tags, comments, likes, profile details and the Rating on a single diary entry
  have no Opnshelf equivalent and are reported as not transferred.
- A List description over 500 characters or a List note over 1,000 is left out
  and reported; a Review over 20,000 characters fails without being shortened.
- The transfer adds three tables and a migration. The backend must be deployed
  before clients that link to it.
