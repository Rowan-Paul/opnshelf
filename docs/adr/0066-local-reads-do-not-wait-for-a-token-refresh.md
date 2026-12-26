# ADR 0066: Local reads do not wait for a token refresh

Status: Accepted

`AuthGuard` restores the caller's OAuth session on every request. When the access
token has expired, that restore refreshes it at the User's PDS first. A refresh
takes about seven round trips, and one lock per account makes every request of
every Device wait for it. Most reads never use the token: they answer from
Opnshelf's own database.

Tranquil gives access tokens that last five minutes, the reference PDS one hour. So
opening Opnshelf after a break nearly always meets an expired token.

The guard never proved that a session is still valid at the PDS on each request. With
a token that hasn't expired it asks the PDS nothing about the session. A revocation
there is noticed at the next refresh, or when Opnshelf uses the PDS.

## Decision

- A GET route that only reads Opnshelf's database is marked `@LocalRead()`. The mark
  is opt-in: a route without it waits as before.
- On such a route the guard accepts a stored OAuth session whose access token is still
  valid. When the token has expired, the first request starts the refresh in the
  background, and requests go ahead for as long as that refresh runs, up to 10 seconds
  after it started. A monotonic clock measures that, so correcting the system time can't
  stretch it.
- One expired token gets one such period per backend process. When a refresh fails or
  takes longer, local reads wait for the PDS again, also when the failed refresh was one
  that a write was waiting for. When the PDS refuses it, the session row is deleted and
  the next request is signed out.
- A token that expired more than 24 hours ago gets no such period. Its first request waits
  for the PDS, as every request did before. A Device that was away that long is the
  likeliest to have been revoked meanwhile, and it opens Opnshelf too rarely for one wait to
  matter much.
- A failure is remembered until new tokens are stored, the session ends, or the token is too
  old for a period anyway.
- The background refresh uses the same path and lock as every other refresh. Refresh
  tokens are single-use, and Tranquil revokes the whole session when one is used twice.
- A local read never gets the session object, and during a refresh the guard neither
  extends the session nor stamps its Device. It also marks the request as unconfirmed.
  Up Next then leaves out its side effects: warming streaming availability and storing
  missing poster colors. They run as before once the session is confirmed.
- Everything else still waits: every write, every read that uses the PDS, bootstrap
  credential sessions, and the routes for Devices, account deletion, Integrations and
  administration.
- A refresh only updates an existing session row. It used to recreate a row that a
  sign-out had deleted in the meantime, which undid the sign-out.

## Consequences

- A session revoked at the PDS keeps reading until its access token expires, as before.
  After that, it can read local data once more: from the first local read its Device
  sends, until the PDS refuses the refresh, and for at most 10 seconds. That read has to
  start within 24 hours after the token expired; later it reads nothing. Waiting gave it
  nothing after the token expired.
- The first open after more than a day away waits for one refresh: about 0.6 seconds with a
  PDS at 80 ms and 2.2 seconds at 300 ms. After that, reads are fast again.
- "Once" holds per backend process, because the period is kept in memory. A restart or a
  second process grants another period, but only while the PDS hasn't answered. Its
  refusal deletes the row, and then there is nothing left to admit.
- The local data includes private Watches, Notes, Library items and Lists that Opnshelf
  has indexed. The session cannot write or reach the PDS.
- The refresh lock is also per process, as it was before: two processes, as during a
  deploy, can still use the same refresh token.
- Signing out, revoking a Device and changing permissions delete the row, which the
  guard reads on every request. They still take effect at once.
- While a PDS is slow or down, local reads work for up to 10 seconds and then fail as
  before.
- A handler that writes or needs `request.user.session` must not be marked. A test follows
  every function a marked route can reach and fails on database writes and session use. It
  doesn't see caches or calls through an interface.
- During a refresh, Up Next doesn't start reading missing poster colors. A later request
  does.

## Considered options

- **A shorter period.** Three seconds would still cover the requests of an app that
  opens. With a slow PDS, reads that arrive later would wait for the rest of the refresh.
- **A period however long ago the token expired.** The first open after a long absence
  would be fast too, but a revoked Device could still read days later.
- **Refresh shortly before expiry.** It leaves the guard's guarantee alone, but needs a
  request in the minutes before expiry, and with five-minute tokens the app is usually
  opened later than that. Refreshing on a timer instead would keep idle sessions alive
  forever and make "last used" wrong.
- **A session object that restores itself on first use, for every route.** Writes would
  start before the session is confirmed, and callers that treat a PDS error as "not
  available" would turn a dead session into a wrong answer instead of a sign-out.
- **Every GET by default.** Some GET routes use the PDS or create rows, so forgetting an
  exception would be a security bug. Forgetting the mark only costs speed.
