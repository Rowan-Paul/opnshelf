# ADR 0065: Local reads do not wait for a token refresh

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
  after it started.
- One expired token gets one such period. When the refresh fails or takes longer, local
  reads wait for the PDS again. When the PDS refuses it, the session row is deleted and
  the next request is signed out.
- The background refresh uses the same path and lock as every other refresh. Refresh
  tokens are single-use, and Tranquil revokes the whole session when one is used twice.
- A local read never gets the session object, and during a refresh the guard neither
  extends the session nor stamps its Device.
- Everything else still waits: every write, every read that uses the PDS, bootstrap
  credential sessions, and the routes for Devices, account deletion, Integrations and
  administration.
- A refresh only updates an existing session row. It used to recreate a row that a
  sign-out had deleted in the meantime, which undid the sign-out.

## Consequences

- A session revoked at the PDS can read local data for at most 10 seconds longer than
  before, counted from its first request after the token expired. That includes private
  Watches, Notes, Library items and Lists that Opnshelf has indexed. It cannot write or
  reach the PDS.
- The OAuth client refreshes at a random moment 10 to 40 seconds before expiry. A Device
  that only does local reads now always refreshes at 10 seconds, so compared with the
  earliest moment a revocation could have been noticed, the limit is 40 seconds.
- That limit is kept in memory, so each backend process counts for itself. The refresh
  lock is also per process, as it was before: two processes, as during a deploy, can
  still use the same refresh token.
- Signing out, revoking a Device and changing permissions delete the row, which the
  guard reads on every request. They still take effect at once.
- While a PDS is slow or down, local reads work for up to 10 seconds and then fail as
  before.
- A handler that needs `request.user.session` must not be marked. A test checks this for
  every controller.

## Considered options

- **Refresh shortly before expiry.** It leaves the guard's guarantee alone, but needs a
  request in the minutes before expiry, and with five-minute tokens the app is usually
  opened later than that. Refreshing on a timer instead would keep idle sessions alive
  forever and make "last used" wrong.
- **A session object that restores itself on first use, for every route.** Writes would
  start before the session is confirmed, and callers that treat a PDS error as "not
  available" would turn a dead session into a wrong answer instead of a sign-out.
- **Every GET by default.** Some GET routes use the PDS or create rows, so forgetting an
  exception would be a security bug. Forgetting the mark only costs speed.
