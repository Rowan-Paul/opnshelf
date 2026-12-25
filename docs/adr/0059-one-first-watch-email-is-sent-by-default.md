# ADR 0059: One first Watch email is sent by default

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

**`FIRST_WATCH_EMAIL_FROM` is both the switch and the cutoff.** Unset sends
nothing. When set, only accounts created at or after it are eligible, so existing
accounts are never backfilled.

**It is sent at most once.** Other notification emails retry after an unclear
failure and accept a possible repeat. This one retries only when the provider
certainly did not take the message (a 4xx, or missing configuration). A timeout,
a 5xx or a crash during sending ends the delivery. Losing one email is better
than sending it twice.

Eligibility is checked when the email is queued and again just before sending.

## Measurement

Success is the share of new accounts with a first Watch within seven days, not
open rate. The backend sends `watch_saved` because the client event `watch_logged`
does not cover the watched-Media-Items step in Onboarding. Imports are reported
separately, through `letterboxd_transfer_completed` and the Integration events.
There is no holdout; it can be added if signups become numerous enough to compare.
