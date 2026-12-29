# ADR 0068: Changelogs open in a dialog after a release

Status: Accepted; amends 0044.

Release Notes are now called **Changelogs**. ADR 0044 announced a new one with a
dot and a card on Home, and its product brief ruled out a popup. The operator
reversed that: people should see what changed right after a release, and reading
it should not take them to a separate page.

## Decision

- The newest unread Changelog opens over **Home** by itself, on both clients. It
  replaces the Home card.
- The choice is made once per app load and account. A Changelog published while
  someone is using the app waits for their next visit. A Web tab opened before a
  release still runs the old version, so this also matches what they have.
- Nothing opens during Onboarding, when the Welcome Tour is due, or over a
  Changelog the User opened from a link.
- Mobile only opens the Changelog of the installed release
  (`INSTALLED_CHANGELOG`), because an update can arrive later than the feed.
- On iOS it opens in the native modal. Android draws a `modal` route as a full page,
  so there the same screens open in a card over a dimmed Home (`ChangelogsCard`), as
  on Web (2026-12-29).
- Showing the newest Changelog marks it read for the account, so it opens on one
  device only. Opening an older one does not. This replaces ADR 0044's rule that
  only the history acknowledges.
- Web has no Changelogs page. `/changelogs` and `/changelogs/<slug>` open the
  dialog and move to Home. They keep their title and sharing image, so shared
  links still preview. `/whats-new` URLs redirect there permanently, because
  published Bluesky announcements use them.

## Consequences

- `/api/release-notes`, `/users/me/release-notes` and `releaseNotesReadAt` keep
  their names. Installed Mobile clients call the first two, and renaming the
  column would only add a migration.
- After the dialog opens, the address bar shows `/`. To share a Changelog, use
  its link in the list.
- Someone who missed several releases sees the newest one. The rest are under
  **All changelogs**.
