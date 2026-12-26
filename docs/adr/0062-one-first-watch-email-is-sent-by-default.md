# ADR 0062: One first Watch email is sent by default

Status: Accepted (issue #920).

Some new Users never log a Watch. One email with a direct link to movie search
may help them start. It is a single message, not a newsletter or a sequence.

## Decision

**It is on by default.** The issue asked for explicit consent. The product owner
chose to send it without a consent step. The Privacy Policy describes it, and the
email has its own unsubscribe link, separate from the Notification categories.
There is no switch in Settings for a message that is sent once. A User who has
switched every Notification email category off does not get it.

**The clock starts when we first have a verified address, not at signup.** Many
external PDSes do not share an address, so a User may only add one later. The
email is due 24 hours after `NotificationSettings.emailVerifiedAt`. Sign-in used
to refresh that timestamp each time; it now changes only with the address.

**`FIRST_WATCH_EMAIL_LAUNCH_AT` is both the switch and the cutoff.** Unset sends
nothing. When set, only accounts created at or after it are eligible, so existing
accounts are never backfilled.

**It is sent at most once.** Other notification emails retry after an unclear
failure and accept a possible repeat. This one retries only when the provider
certainly did not take the message (a 4xx, or missing configuration). A timeout,
a 5xx or a crash during sending ends the delivery. Losing one email is better
than sending it twice.

**It suggests titles, not only a search box.** Three widely seen movies come from
the Onboarding deck and three titles from this week's trending list, the same for
every User. Unreleased titles are left out. If TMDB fails, the email goes out without them. Below them it offers
Letterboxd Transfer and every Integration. A new Integration needs an entry in
`first-watch-email.ts` and a PNG logo in `apps/web/public/integrations/`.

Eligibility is checked when the email is queued and again just before sending, with
the address as it is at that moment. If the User replaced their address in between,
the new one gets its own 24 hours.

## Measurement

Success is the share of new accounts with a first Watch within seven days, not
open rate. The backend sends `watch_saved` because the client event `watch_logged`
does not cover the watched-Media-Items step in Onboarding. Imports are reported
separately, through `letterboxd_transfer_completed` and the Integration events.
There is no holdout; it can be added if signups become numerous enough to compare.
