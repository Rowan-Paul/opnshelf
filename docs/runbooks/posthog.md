# PostHog instrumentation

Project: [OpnShelf EU, 133952](https://eu.posthog.com/project/133952).
[Product health dashboard](https://eu.posthog.com/project/133952/dashboard/562597).

## Production configuration

The Backend needs `POSTHOG_KEY` set to this project's capture key. `POSTHOG_HOST`
is optional and defaults to `https://eu.i.posthog.com`. The hard gate also requires
`NODE_ENV=production` and `BACKEND_PUBLIC_URL=https://api.opnshelf.xyz` (trailing
slashes accepted). Staging and local environments never report, even with a key.
Configuration was added to the schema and README; deployment variables were not
read or changed as part of implementation. Configure the production Backend during
the approved rollout. Never use a personal source-map upload token for capture.

Web keeps its existing origin gate and `/ingest` EU proxy. Mobile keeps its
production API, release-mode and non-placeholder-key gates. No native dependency
or app-version change is needed; Mobile release route is an approved OTA update.

Backend capture uses the documented [HTTP event endpoint](https://posthog.com/docs/api/capture#single-event),
with a three-second timeout and at most 64 concurrent requests. Events are best-effort:
a failed capture logs only a sanitized HTTP status or network/timeout category, never
retries or fails a business operation, and process termination
can lose in-flight events. There is no durable analytics outbox. This is product
telemetry, not an audit ledger or financial count.

## Event contract

All events have `platform=web|mobile|backend`. Existing `source` fields remain
for compatibility; new code uses `surface` for UI location and `provider` for
Trakt/Popfeed. Backend `distinct_id` is the same User DID identified by both clients.
No raw content, usernames, emails, filled-in routes, tokens or request/response
bodies are added.

Every client event also carries `page`: the route it happened on without its
identifiers, such as `/profile/*/achievements` or `/settings/privacy`. Web and Mobile
write the same name for the same page (`analyticsPage` in `packages/api`). Group by
`page` to see where a follow, like or card click came from; the older `source` values
mix client names and places. A `$pageview` or `$screen` is sent for each new
`page`, and for every Movie, Show, Season and Episode opened.
Before the December 2026 change it was sent for each section, so counts from before
and after do not compare.

"The December 2026 change" below was written on 28 December 2026. It is live on Web
and Backend from the first release after that date, and on Mobile from its OTA update.

The HTTP success interceptor has an explicit controller/handler
allowlist and copies only categorical values. Add tests when extending that list.

| Event | Owner | Meaning and useful properties |
| --- | --- | --- |
| `account_created` | Backend AuthService | First local account creation; `method` is `password`, `google`, `apple` or `oauth`. A stable event UUID and persisted creation timestamp guard duplicate observations. Replaces client `user_signed_up`. |
| `user_logged_in` | Backend OAuth callback | Successful sign-in, excluding permission replacement. Stable session event UUID. Counts completed OAuth sessions, not restored sessions or bootstrap registration. |
| `integration_permission_changed` | Backend OAuth callback | An authorized permission replacement completed; categorical `integration`. |
| `integration_connection_requested` | Clients | Connection request accepted; `provider`. OAuth can still be cancelled or fail. |
| `integration_connected` | Backend adapters | Credentials/connection successfully saved. |
| `integration_connection_failed` | Backend Trakt callback | Cancellation or failure after owner recovery from state; fixed `reason`/`stage`, no raw error. Invalid unreadable state has no attributable User event. |
| `integration_settings_saved` | Clients | API accepted settings; `provider`, `direction`, `history_scope`, `record_types`. |
| `integration_action_completed` | Clients | API accepted an action: `sync`, `pause`, `resume` or `disconnect`; does not assert a finished run. |
| `integration_issue_action_completed` | Clients | API accepted a choice/retry; `provider`, `action`, `record_type`, `all_ratings`. Does not assert successful retry. |
| `integration_sync_prepared` | Backend core | Initial comparison persisted, before transfer batches. |
| `integration_sync_completed` | Backend core | A batch that transferred something, emptied the backlog, changed the attention count or recovered. `transferred_count`, `remaining_count`, `needs_attention_count`, `duration_ms`, `direction`, `caught_up`. Idle checks and checks of an unchanged backlog are excluded; until the December 2026 change the latter were about half of these events. |
| `integration_sync_failed` | Backend core | Start of a failure episode; categorical error type and HTTP status only. Lock contention is deferred without a failure event. |
| `integration_reconnect_required` | Backend core | Transition requiring reauthorization, including escalation from an existing failure. |
| `integration_sync_recovered` | Backend core | First successful transfer/check batch after a run error; not a promise that every item is resolved. |
| `integration_attention_changed` | Backend core | Attention count changed during a run. |
| `show_page_not_found` | Web show-page 404 | The API returned 404 for a numeric public TMDB ID and the 404 page was rendered. Includes `http_status: 404`. `show_url` is rebuilt from the ID and a fixed placeholder slug. The incoming URL, slug, query and fragment are never copied. This is not an exception. |
| `$exception` (Web route boundary) | Web page error | Includes the static `route_template` and `http_status` when the error has one. On Movie detail, Movie credits and Show detail routes, `page_url` is rebuilt from the numeric catalogue ID and a fixed placeholder slug. Other routes, incoming slugs, queries and fragments are not copied. |
| `search_performed` | Shared React hook | First completed first-page result for a query/tab visit. Ignores placeholders, refetches and page appends. Only query length leaves the client. |
| `watch_saved` | Backend HTTP success, Check-in completion | A User logged a Watch in either client, including the Onboarding step and a completed Check-in; `watch_scope` is `movie`, `episode`, `season` or `show`, `via` is `manual` or `check_in`. Use this for first-Watch funnels. Excludes sync and Letterboxd Transfer. |
| `watch_logged` | Clients | The client's own view of a manual Watch: `date_kind`, `items_logged`. Before the December 2026 change it missed Up Next, single Episode marks on Web and Onboarding. |
| `watch_removed` | Backend HTTP success | `watch_scope`, and `mode`: `latest`, `all`, or `single` for one entry in the Watch history. |
| `watch_date_changed` | Backend HTTP success | `watch_scope`; `date_kind` is `specified` or `undated`. |
| `check_in_started` | Backend HTTP success | `media_type` is `movie` or `episode`; `replaced` when it took the place of another Check-in. |
| `check_in_cancelled` | Backend CheckInsService | An active Check-in was removed. A replaced one is only reported by `replaced`. |
| `check_in_bluesky_prompt_answered` | Backend HTTP success | First answer to posting Check-ins; `accepted`. |
| `check_in_bluesky_posting_changed` | Backend HTTP success | The setting was saved; `enabled`. |
| `check_in_bluesky_post_finished` | Backend HTTP success | `status` is `posted` or `failed`. |
| `achievement_unlocked` | Backend AchievementsService | One tier reached, once per User; `achievement`, `tier` (1 is the first). Tiers reached before Achievements existed are excluded. |
| `pick_for_me_requested` | Clients | The form was submitted; `minutes`, `media_type`, `progress`, `has_genre`, `service_count`. Shortcuts open the result page directly: count those with `page`. |
| `featured_item_opened` | Clients | `target` is `media` or `source`; `media_type`. |
| `atmochi_opened` | Clients | The Atmochi on a profile was opened. |
| `atmochi_visibility_changed` | Backend HTTP success | `visible`. |
| `letterboxd_transfer_uploaded`, `letterboxd_transfer_started`, `letterboxd_transfer_retried` | Backend HTTP success | An export was read, the User confirmed it, or ran the failed rows again. |
| `letterboxd_transfer_completed` | Backend transfer worker | One run finished writing. `watches_imported` counts the Watches this run added, not those of earlier runs; `failed_count` counts rows still failed. `watches_imported` is 0 when only other records came over, so filter on `> 0` for a first successful import. No titles. |
| `letterboxd_transfer_discarded` | Backend transfer service | `status` is where the transfer was: `matching`, `ready`, `transferring` or `completed`. |
| `rating_cleared`, `review_updated`, `review_deleted`, `review_unliked` | Backend HTTP success | Request succeeded. |
| `review_bluesky_post_retried` | Backend HTTP success | `status` of the new attempt. |
| `list_updated`, `list_deleted`, `list_reordered`, `list_item_note_saved`, `list_item_note_removed` | Backend HTTP success | No List names, notes or items. |
| `list_add_retry_queued`, `list_add_retry_finished` | Backend HTTP success, retry worker | A rate-limited List add was queued, and how it ended: `outcome` is `saved`, `cancelled`, `cancelled_by_user` or `unconfirmed`. |
| `circle_created`, `circle_renamed`, `circle_deleted`, `circle_member_added`, `circle_member_removed` | Backend HTTP success | No Circle names or members. |
| `streaming_services_saved` | Backend HTTP success | `service_count` only. |
| `note_saved`, `note_deleted` | Backend HTTP success | Explicit app writes; no Note text or title. Sync writes have their own outcome events. |
| `data_visibility_change_requested` | Backend HTTP success | Migration/default change accepted; `category`, `visibility`. Not a completion event. |
| `data_visibility_change_completed`, `data_visibility_change_failed` | Backend privacy services | The records moved, or the change stopped until the User retries; `category`, and `visibility` or `reason` (`rate_limited`, `conflict`, `error`). `lists` counts each List, so one request can end in several events. |
| `notification_permission_responded` | Mobile | OS permission prompt result; `granted`. |
| `notification_device_registered`, `notification_device_removed` | Backend HTTP success | Device registration/removal accepted; no token. Registration includes token refresh. |
| `notification_preference_changed` | Backend NotificationsService, unsubscribe link | A stored preference really changed (two saves at the same instant can both count); categorical `setting`, boolean `enabled`, `via` is `settings` or `unsubscribe_link`. |
| `notification_email_confirmed` | Backend HTTP success | The User confirmed a Notification address. |
| `notification_delivery_processed` | Backend worker | `channel` is `email` or `push`, `category`, `outcome` is `accepted` or `skipped`. Accepted means handed to the provider, not delivered to a human. |
| `notification_delivery_failed` | Backend worker | Terminal retry exhaustion; channel/category only. |
| `notification_opened` | Mobile bridge | Valid internal Notification destination opened; allowlisted section only. |
| `release_notes_read` | Backend HTTP success | Read acknowledgement persisted after history was shown; not every history visit. |
| `account_deletion_requested` | Backend HTTP success | Deletion accepted, including immediate local deletion; `delete_pds_data`. Not proof of background PDS completion. |
| `blog_mirror_settings_saved` | Backend HTTP success | Publication/format settings accepted; URI and name omitted. |
| `blog_mirror_synced`, `blog_mirror_sync_failed` | Backend mirror service | Actual document synchronization result, without the Review text or document URI. |
| `review_published` | Clients | `mirror_requested` replaces misleading `mirrored_to_blog`; actual mirror outcomes are separate Backend events. |

## Movie detail page errors

For a Movie page exception with a 5xx API response, search the Railway Server
logs for `request_id=<api_request_id>` from the PostHog event. The UUID comes
from the API response, not the page URL or request body. The event also includes
the HTTP status, loader runtime, content-type category, and an allowlisted
`api_error_category`: `tmdb_rate_limit`, `tmdb_http_error`, `tmdb_unavailable`,
or `unclassified`. An unclassified error or missing ID does not establish a
TMDB failure; an intermediary may have produced the response. No raw upstream
details or page URLs are included.

## Watch mutation failures

- For Movie Watch writes with a disconnected repository socket, match
  `request_id` from PostHog to `watch_write.pds_failure` in Railway. An
  `unconfirmed` outcome means no success reply was seen; it does not mean the
  repository did not save the Watch. Do not retry on that evidence alone.
- For a Web show removal with no response, search Railway for
  `clientRequestId` using the event's `client_request_id`. The client ID is
  per request, accepted only as a UUID on this endpoint, and cannot replace
  the server ID. `watch_delete.client_disconnected` records a dropped
  response. `watch_delete.pds_outcome` records how many targeted Watches
  were confirmed absent (deleted or already missing) and how many could
  not be confirmed. This is a repository outcome, not a local-index check.
  No event with that ID does not prove a request reached the server.
- For account contention, `account_lock.acquisition_failed` distinguishes a
  query timeout from another database error. For contention, match the
  namespace and `accountHash` to an `account_lock.acquired` event at the time
  of the failure. Use that event's `lockId` to trace the holder's operation and
  check whether the lock had already been released. A pre-lock failure never
  confirms a repository write.

These diagnostics do not include media IDs, account identifiers, record keys,
tokens, or request and response bodies.

## Identity and privacy

Both clients identify the verified current User when a persisted session is restored,
without reporting another login or setting a client-clock `first_login_date`;
account creation time comes from the Backend event timestamp. Switching between
known DIDs resets the SDK identity;
logout/expiry resets it too. Auth callbacks no longer manufacture signup events from
`needsOnboarding`, and permission callbacks do not count as new sign-ins.

Web automatic DOM capture and session recording are explicitly disabled, and Mobile
automatic touch capture is disabled. Manual navigation/product events and exception
capture remain. This avoids relying on generic URL stripping to sanitize replay or
automatic interaction payloads. Re-enabling recording needs a separate synthetic-data
privacy verification of its full payloads, including authentication redirects.
Existing exception scrubbing/fingerprinting and 401/429 exclusions are unchanged.

The PostHog SDK adds page addresses under many names: `$current_url`, the session's
entry page, the person's first page, the previous page, each `$web_vitals_*` metric,
and on Mobile the link that opened the app. `preparePostHogEvent` in `packages/api`
removes all of them for both clients, including inside `$set` and `$set_once`, and drops
the SDK's own rate-limit warning, whose text holds the address. Only
the referring site's domain stays. A Web `$pageview` keeps the origin, its section
and a title for Movie, Show, Season and Episode pages (Mobile sends no titles). After an SDK upgrade, check its events for new
address properties: a new name passes the filter until it is added there. Events
captured before the December 2026 change still hold the old values.

## Dashboard changes and rollout checks

The dashboard holds seven insights: Mobile active users, Web unique visitors,
Activation, three `watch_logged` charts, and Top movie and show pages. The Trakt setup,
Popfeed setup, Sync health and Completed sign-ins insights below are saved, but are
not on the dashboard.


- [Activation](https://eu.posthog.com/project/133952/insights/l48yuLaJ):
  account created → onboarding complete → first Watch within seven days. No manual
  email step, so externally verified accounts are included.
- [Trakt setup](https://eu.posthog.com/project/133952/insights/OejRB4Bx) and
  [Popfeed setup](https://eu.posthog.com/project/133952/insights/KderT7vo): connected →
  settings saved → prepared. Each filters every step to one provider, so activity
  across different integrations cannot complete the same funnel.
- [Sync health](https://eu.posthog.com/project/133952/insights/1vnCJxjC): failure,
  reconnect and recovery episodes by provider. This is not a per-check failure rate.
- Mobile active users is explicitly labelled Mobile. The two retired Import charts
  remain saved as historical insights and were removed from the current dashboard.
- Original/replacement query definitions and saved identifiers are recorded in
  [the change snapshot](../research/posthog-insights-2026-11-07.json).

These live dashboard changes are already applied; their new event series are empty
until the code deploys and production Backend capture is configured. Existing client
bundles may continue emitting legacy `user_signed_up` or client login events; the new
account-created funnel avoids mixing legacy signup semantics. The Completed sign-ins chart filters `platform=backend`, excluding legacy client
login events during rollout. No historical data was rewritten or deleted.

After the approved deployment, inspect event arrival using ordinary traffic, confirm
DID linking and provider properties, and verify a naturally occurring sync outcome.
Do not publish real public records just to produce analytics evidence. Do not equate
an empty new series with zero real product activity before capture is enabled.

## Verification for this implementation

- `pnpm typecheck` and `pnpm check` passed; existing lint warnings remain.
- `pnpm --filter web run test`: 657 passed, one skipped.
- `pnpm --filter mobile run test`: 652 passed, one skipped.
- `pnpm --filter backend run test`: 1470 passed, 132 skipped. The skipped groups
  include local-database integration suites; no shared database was used.
- `pnpm --filter backend run build` passed, including Prisma and lexicon generation.
- `pnpm generate:api` completed with no OpenAPI/generated-client changes;
  `pnpm --filter @opnshelf/api exec tsc --noEmit` passed.
- `git diff --check` passed.

Source changes were reviewed against `CODING_STANDARDS.md` and the React checklist.
No UI layout or loading-state changes were made. No deployment, Mobile publication,
real-record smoke test, or production event-ingestion test was performed.
