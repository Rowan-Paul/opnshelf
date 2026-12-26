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
  their dated history for the year links. Nothing is cached, like the Shelf.
