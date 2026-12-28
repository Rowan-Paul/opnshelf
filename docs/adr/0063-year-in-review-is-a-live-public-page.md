# ADR 0063: Year in Review is a live public page

Status: accepted; implemented for issue #923.

## Context

The yearly Watch Recap is a private snapshot saved for one notification. It
only exists for Users who receive that notification, only after New Year, and
nobody else can open it. The feature request asks for something to share: a
link, and preferably an image.

## Decision

Year in Review is a separate page at `/profile/{handle}/year/{year}` on both
clients (ADR 0023). It is computed on request from the Shelf and stores nothing.
Any year with dated Watches works, including the running one, and a corrected
watch date shows up immediately. The Watch Recap stays private and links to it.

Access is the Shelf's own rule (ADR 0046): `WatchReadGuard` on the endpoint.
There is no separate "publish my year" switch, because every number on the page
can already be derived from a public Shelf and public Ratings. The Web App's
`/api/og` renders both images with an anonymous read, so a private year cannot
end up in an image, not even for its owner. Clients hide the share actions then.

The response carries calendar days, never the owner's timezone or the time of a
Watch: the page needs neither, and the timezone is a private setting.

The owner also gets a chart of the hours they watched at. Hours on the owner's
clock would tell everyone their timezone and daily routine, so they come from an
endpoint of their own that answers only the owner, never from the public
response. That also keeps the page the same for everyone when it is rendered on
the server, where nobody is signed in. Integrations and transfers store a date
without a time as noon exactly, so those Watches are left out and counted apart.
Nothing stored marks them as such: after the owner changes timezone, older
date-only Watches no longer fall on noon and do count, at the shifted hour.

The page stands on its own. It keeps the profile's URL but not its header and
tabs, and Mobile draws its own top bar. It opens with the year itself and shows
every title as a case on a shelf, filed by month: the thickness of a case is the
number of Watches that month. The cases are the disc cases of the Achievements
shelf, in the same six cover colours. A month sends at most 24 titles and the count of
the rest. Each year has its own colours, picked by year from a fixed set in
`packages/api/src/year-in-review.ts`; both clients and both images use it. They
are artwork like Achievement covers, the same in light and dark, not tokens.

Below the User's own year stands **Year on Opnshelf**: how many Users watched
how much in that year, and the titles with the most viewers. It reads public
Watches only, through the same owner check as every other public read. A total
over everyone would give private Watches away: subtract the public Shelves and
what remains is private, which on a small product can be one person. For the same
reason a private year is never compared with the total, and a title needs two
viewers before it is ranked. The endpoint takes no User and has a UTC year, so
the User's share of it is taken from their own Watches in that UTC year. One
result per year is kept in memory for ten minutes, because every review of that
year asks for the same three aggregates.

Watch time and genres are left out. Runtimes and genres are not stored, so one
page could need hundreds of TMDB requests, which ADR 0057 paces at 30 per
second for the whole product. Adding them means storing both on `Movie`, `Show`
and `Episode` first, with a backfill.

On iOS the Mobile App shares the image file. React Native's share sheet takes no
files on Android, and `expo-sharing` is a native module that cannot ship over
the air, so Android opens the image in the browser.

## Consequences

- A shared link changes when the Shelf changes, and stops working when the owner
  makes their Watches private. Images that were already saved or cached by other
  services cannot be recalled.
- Each view reads one User's Watches for one year, plus the distinct years in
  their dated history for the year links. That part is not cached, like the
  Shelf.
- Watches made private stay in the Year on Opnshelf totals for up to ten minutes,
  plus the ten minutes a browser may keep them. They are only a number there.
