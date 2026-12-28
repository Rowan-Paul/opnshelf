# ADR 0049: Trakt Sync links records alongside one-time Import

Status: Accepted. The one-time Import, retention and handoff provisions are superseded by [ADR 0050](0050-remove-one-time-trakt-import.md).

Trakt Sync provides optional ongoing transfer in either direction or both.

Sync needs account-scoped links between individual records and a remembered synchronized state, retained through disconnection until Opnshelf account deletion. Propagate edits and removals only for linked records, preserve unrelated destination data, and prevent echo writes. Include public records changed by other AT Protocol clients. Preserve Opnshelf Watch identity when dates change, as required by ADR 0042. Conflicting changes in two-way sync require resolution rather than guessing from timestamps that may reflect ingestion or historical rating dates. Account deletion removes the local sync state and access, not records already exported to Trakt.

Trakt's representational limits must not silently alter Opnshelf history. Link initial Watches only when a same-media, same-minute match is unambiguous and one-to-one. Preserve local timestamps and rewatch counts; report unrepresentable duplicates rather than inventing dates. No date Watches stay without dates.

The first version uses public Watches and Ratings, with explicit publication acknowledgement before importing private Trakt history. ADR 0048 now provides private Shelf storage. This first sync version still handles public Watches only: hold Watch transfers while the Shelf is private or changing privacy, and share the existing account lock with migration and deletion. Users can disable Watch sync and continue syncing public Ratings. Setup and management have parity in Web and Mobile.


The cost is persistent reconciliation state and item-level conflicts instead of a stateless copy job. This supports honest outcomes and prevents silent data loss. The detailed product rules and implementation verification requirements are in [the design brief](../prd/trakt-sync.md).

## List and watchlist extension (2026-10-15)

The operator requested custom List and watchlist sync, including private Trakt
data with an explicit publication warning. Both are independent opt-in types,
off for existing connections. The shared direction and history scope apply.
Watchlist sync is separate from custom Lists; Trakt's automatic watchlist
removals are ordinary source membership removals. Favorites use a separate scope, as defined below.

Retain each destination's visibility. New Opnshelf Lists follow the User's List
default; new Trakt Lists inherit the source visibility. One publication acknowledgement covers all selected types. It includes List
transfers in either direction; existing Watch/Rating consent does not silently
acknowledge newly enabled List transfers. Sync does not silently change a privacy setting. Private
Lists use their reference Spaces repository under the existing account lock;
privacy migrations hold List sync until the move finishes. The accepted Spaces
alpha concurrency limitation in ADR 0048 still applies.

Pair only an unambiguous same-name custom List, and pair the watchlist by its
role. Remember stable record IDs after pairing so renames do not create new
Lists. Reconcile names, descriptions, ordered memberships and item notes. Initial
two-way differences and concurrent edits require a source choice for the List.
One-way transfers preserve destination-only memberships until they become
linked; removals apply only to previously synchronized memberships. Unsupported
media, missing TMDB mappings and length limits remain visible in Needs attention
instead of truncating text or dropping items. Existing destination-only metadata
is preserved. Default Lists cannot be deleted.

A failed or interrupted multi-record transfer is not a cross-service transaction.
Retain its intent and remote creation identity; verify state before retrying.
Partial state that differs from both expected versions requires a source choice
rather than overwriting intervening edits. Complete authoritative reads precede
removal decisions. Local manual order remains a database projection, as in the
existing Lists feature.


## Accepting a List gap (2026-12-28)

Trakt can permanently count more items in a List than any of its reads or its own
Web page return. Requiring a complete read then holds that List forever, and
ignoring it stops it syncing. The operator chose to let the User accept the gap
for one List, watchlist or Favorites.

This is the one exception to "complete authoritative reads precede removal
decisions". The User confirms the exact number of missing items after seeing which
titles would leave Opnshelf. The List then syncs while that number stays the same:
removing an item on Trakt lowers both the count and the returned items, so an
unchanged gap still proves the removal. The acceptance covers the reviewed contents
until they have synced; if Trakt returns other items first, the User reviews again. Any other gap holds the List again, and a
complete read ends the acceptance. Gaps that would remove something are never accepted automatically, because a
temporary bad read looks the same and would delete memberships.

## Asking only when a choice matters (2026-12-28)

Needs attention listed items for which the User had nothing to decide: an empty
Opnshelf watchlist next to a filled one on Trakt, the same watchlist twice, and
short Trakt comments that could only be ignored. The operator asked Sync to settle
these itself. This narrows the rules above only where stated here.

- **An empty watchlist or Favorites.** When one side has never synced and is empty,
  a two-way sync copies the filled side instead of asking. Nothing the User entered
  can be lost: Sync reads the empty side again right before it fills it. Future-only sync still asks, because copying would import the history
  it excludes. Custom Lists still ask: a shared name does not prove they are one List.
- **Pairing by role.** The watchlist and Favorites always pair with their counterpart,
  also when Trakt's version cannot be read or represented. One problem is then
  reported once. If either half was ignored, the pair stays ignored.
- **A List gap without removals.** A short List that Opnshelf lacks, or has only as an
  empty List, is imported as returned. It then keeps syncing while the gap stays the
  same and everything synced before is still returned. Any removal, and any other
  gap, still needs the User's acceptance: a temporary bad read looks the same, but
  can only delete memberships through a removal. That includes items only Opnshelf
  has, and deleting the List in Opnshelf, which would also delete the items Trakt
  never returned. A List deleted or renamed while it needed a choice still asks.
  Removing single items in Opnshelf is an ordinary edit and is sent without asking.
- **Short comments.** A comment that never synced as a Review is not reported. It is
  imported if Trakt later counts it as a Review, or linked when Opnshelf already has
  the same Review.

## Favorites extension (2026-10-15)

The operator requested Favorites after the List extension merged. Pair the
Opnshelf default Favorites List with Trakt's dedicated Favorites feature by role,
independently of custom Lists and watchlist. Favorites is opt-in and disabled for
existing connections. Reuse List reconciliation, history scope, direction,
conflict recovery, and the single shared publication acknowledgement.

Trakt Favorites supports movies and shows only. Preserve unsupported seasons and
episodes in Needs attention without converting them to parent shows. Read the
account's `limits.favorites.item_count`; capacity failures never truncate data.
Transfers add before removing, so a replacement at capacity needs space freed on
Trakt before retrying. Names and descriptions stay local to default Lists; notes
and order are synchronized. Favorites cannot be deleted as a List.

Private Opnshelf Favorites remain available for inbound sync. Hold private
outbound Favorites in Needs attention until Trakt's effective privacy behavior
is verified; do not assume the public/private account flag proves preservation.
No separate one-time Import is added. See [the investigation](../research/trakt-favorites.md).


## Notes, Library and Reviews extension (2026-10-15)

The operator requested Notes, Library and Reviews as ongoing scopes in the
selected direction. All start disabled for existing connections. Each reuses
stable account-scoped links, history scope, conflict choices, ignore/retry,
pending intents and authoritative readback. These scopes require fresh content
publication consent; the clients retain one shared acknowledgement checkbox.
Saved Watch or List consent alone does not authorize these new transfers.

Standalone media Notes are distinct from List item notes. Pair only an
unambiguous media tuple, preserve destination visibility, and use source privacy
for new Trakt Notes. Multiple Notes for one media tuple, person/List attachments,
Notes with a spoiler flag, and text beyond Opnshelf's limit need attention rather
than merging, dropping flags, or truncating text.

Library sync transfers ownership and supported Format only. Pair by media tuple
and Format. Local Library item notes and Box Sets stay local and survive inbound
updates. Multiple owned Formats cannot be collapsed into Trakt's single
collection entry. Missing/unsupported collection metadata and unrepresentable
video/audio details need attention; never default an unknown Format to Digital.
A different destination Format is not overwritten as an unrelated membership.
Private outbound Library Items are held pending verified Trakt collection privacy.

Sync authored top-level Reviews; short comments and replies are not imported as
Reviews. A synced Review that Trakt reclassifies as a comment stays visible, so it
cannot look deleted; see "Asking only when a choice matters" for other comments. Match existing unlinked Reviews
only by identical content and spoiler state, with an unambiguous pair. Separate
pieces about the same title remain separate Reviews. Preserve local Review titles;
new imports use the media title as a neutral title. Inline Trakt spoiler markup
sets the whole-Review Spoiler Flag without rewriting the original text.

Trakt classifies text of at least 200 words as a Review and requires English.
Hold shorter outbound Reviews instead of padding or publishing a short comment;
Trakt validation failures remain actionable. Imported Reviews disable blog
mirroring and never create Bluesky Cross-posts. Inbound edits/deletion of existing
Reviews with a Blog Mirror are held to avoid bypassing the managed mirror lifecycle.
Privacy Alpha's accepted reference-Spaces concurrency limit still applies to
private Notes and Library writes; no new atomicity claim is made.
