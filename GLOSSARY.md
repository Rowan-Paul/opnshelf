# opnshelf

A social media tracking and review platform where users log, rate, and review movies and TV shows.

## Language

**Completion confetti**:
An optional celebration when a successful Watch completes a Season or catches a
Show up with its aired episodes. Controlled per device in Preferences >
Appearance, enabled by default, and always suppressed by reduced motion.

**Data Visibility**:
A User's choice of Public or Private for their content: by category for the Shelf,
Library Items and Notes, and per List with a default for Lists. Settings remain ordinary account preferences; they are not synchronized to Spaces.
_Avoid_: Sync (visibility controls who can read, not whether data is synchronized)

**Private Settings** (retired):
The former experiment that synchronized the 12/24-hour preference to a Space.
Retired by ADR 0048; ordinary timezone and time-format preferences remain.

**Space**:
An AT Protocol access-control and synchronization boundary. Each author has a separate repository inside it. Privacy Alpha uses owner-only Spaces: one for each category and a separate Space for each private List. A Space is a protocol boundary, not an Opnshelf Circle or List.

**Changelog**:
Opnshelf's user-facing announcement explaining what changed in a release, available in the Web App and Mobile App. The list of them is labelled **Changelogs**. The newest unread one opens over **Home** after a release. A Changelog is the complete version of the shorter announcement published on Bluesky. The feed URL, API and database keep the former `release-notes` name.
_Avoid_: Release Notes and What's new (the former names), Notification (reserved for media, sync health and Watch Recap delivery), Bluesky Cross-post (reserved for a User's Review or Watching Check-in announcement)

**Rating**:
A user's numeric 1–10 score for a specific media item, with no text. Its own first-class entity. Each user has at most one Rating per media item. A Rating can exist with no Review and a Review with no Rating — the two are independent.
_Avoid_: Review (a Review is the long-form text, not the score)

**Review**:
A user's long-form textual piece about a media item, stored as an opnshelf-controlled `xyz.opnshelf.review` record. A Review carries no numeric score — the score is a separate Rating. A bare "8/10" with no prose is a Rating, not a Review. A user may write zero or many Reviews about the same media item (e.g. a first-watch piece and a later rewatch essay). There is no minimum length: **Trakt Sync** treats every top-level Trakt comment on a media item as a Review. A Review may optionally be mirrored to the author's own standard.site blog as a `site.standard.document`.
_Avoid_: Rating (the numeric score is a separate entity)

**AT Store Review**:
A user's 1–5 star assessment of Opnshelf for the AT Store directory, optionally accompanied by text. It evaluates Opnshelf as a whole rather than a **Media Item**, and is therefore distinct from both a **Review** and a **Rating**.
_Avoid_: Review (reserved for long-form writing about a Media Item), Rating (reserved for a Media Item score)

**Spoiler Flag**:
An author-declared marker on a Review meaning the body contains spoilers, whole-review granularity (no inline spans). The Review title is outside the spoiler boundary by author contract: it stays visible on every surface, including the Bluesky Cross-post, so authors must keep titles spoiler-free. Absence of the flag means "no spoilers", including for all pre-existing Reviews.
Surfaces that cannot render a Spoiler Shield — the blog mirror — carry a leading spoiler warning as body prefix and as the document's description/excerpt instead of redacting content; the author's own blog audience gets a warned full text, never a stub.
_Avoid_: Spoiler tag (suggests inline spans), spoiler warning (that's the reader-facing shield, not the author's marker)

**Spoiler Shield**:
The reader-facing cover shown in place of a flagged Review's body (excerpt cards and detail pages), removed by an explicit tap/click to reveal. Reveals are ephemeral — nothing is persisted per review. An account-level "always show spoiler content" setting suppresses Shields entirely. Shields never apply to the author's own Reviews; logged-out readers always get Shields.
_Avoid_: Spoiler overlay, blur (implementation details), spoiler warning (ambiguous with the Flag)

**Bluesky Cross-post**:
An optional, one-time Bluesky post published with a newly created Review the User selects, linking to its canonical Review page, or with each new **Watching Check-in** on a Public Shelf once the User has chosen to post check-ins, linking to the movie or episode. It is an independent post, not a synchronized mirror: later Review edits or deletion, and finishing, cancelling or replacing the check-in, do not change or delete it.
_Avoid_: Share (too broad), Bluesky mirror (implies ongoing synchronization)

**Your Reviews**:
The authenticated user's own Reviews for a specific media item, listed in the sidebar for quick access and editing. Plural — a user can have more than one Review per media item.

**Community Review**:
A review from any user, visible to all visitors. Distinct from "Your Review."
_Avoid_: Public review

**Review Like**:
A user's expression of appreciation for another user's review. Only possible on reviews that are not your own.
_Avoid_: Heart, upvote, helpful vote

**Publication**:
A `site.standard.publication` record in a user's PDS that the user already owns (e.g. a Leaflet publication). A user may optionally select one in their opnshelf settings as the target for blog-mirrored Reviews. opnshelf does **not** mint publications; reviewing does not require owning a blog. When a Review is mirrored to a blog, the resulting `site.standard.document`'s `site` field points at the chosen publication.

**Blog Mirror**:
The current external blog document that opnshelf keeps synchronized with a Review. A Review has at most one managed Blog Mirror; disconnecting pauses it, while changing its **Publication** abandons it unchanged and the next mirrored publish creates a new Blog Mirror as the historical copy remains independent.
_Avoid_: Blog copy (does not distinguish the managed mirror from abandoned historical copies), blog version (implies revision history)

**Media Item**:
A movie, show, season, or episode that can be tracked, reviewed, and listed.

**Movie Collection**:
The movies TMDB groups as one series, such as the Mad Max movies, in release order with undated movies last. A movie's page shows its Movie Collection as a poster rail for switching between those movies, marked with the viewer's Watches, and names it without TMDB's trailing "Collection" ("Mad Max movies"). A movie that stands alone, or is the only movie in its collection, has none.
_Avoid_: Franchise, Film series, Collection on its own (see **Notification Collection** and **Library**)

**Streaming Service**:
A flat-rate subscription video service on which a Media Item can be watched in a given watch country — Netflix, Disney+ and the like, as listed by TMDB/JustWatch. Rent, buy, free and ad-supported availability are not Streaming Service availability. Availability is reckoned per **season** for shows, so a show can be on a Streaming Service while its newest season is not.
_Avoid_: Provider, watch provider (collides with **Provider Sign-In**'s identity providers), platform, subscription (that is the user's relationship to a service, not the service), channel

**My Services**:
The set of **Streaming Services** a user says they subscribe to, chosen for their watch country in Settings or during **Onboarding**. Drives the "Popular on [service name]" rows on **Discover**; it is never applied to another user's pages. Changing watch country keeps the chosen set but only services that exist in the new country count.
_Avoid_: Subscriptions, my providers, my platforms

**Up Next**:
A user's queue of shows with an aired, unwatched next episode, one entry per show, shown on their profile. Anyone can view a user's Up Next; its owner can filter by any selected **Streaming Services**, without changing their saved subscriptions.
_Avoid_: Continue watching, watchlist (that is a List of items not yet started), queue

**Pick for me**:
A private choosing surface that combines a User’s Up Next and watchlist movies and shows to suggest one random eligible movie or a run of consecutive episodes within the time available, allowing for breaks. Filters narrow the choices by media type, genre, starting or continuing, and Streaming Services (initially My Services); skipping offers another title without changing Watches or Lists.
_Avoid_: Recommendation engine (the choice is random within the User’s existing titles), Up Next (the picker also includes watchlist items)

**Notification Collection**:
The saved selection of Media Items from a release Notification, presented within Discover. It preserves the original titles for the recipient to revisit from email or Mobile App push.

**Watch Recap**:
A saved summary of a User’s dated movie and episode Watches for a completed week, month, or year in their timezone, including rewatches, most-watched titles, and first and last Watches. Email and Mobile App push open the same private recap. A yearly recap links to that year's **Year in Review**.

**Year in Review**:
The page at `/profile/{handle}/year/{year}` on both clients that sums up one calendar year of a User's dated Watches in their own timezone: totals, every title as a disc case on a shelf filed by month, most-watched shows with the days and months they were watched, top movies with the days they were watched, Watches per month and per weekday, busiest day, longest streak, and first and last Watch with the number of days between them. Only the User also sees their Watches per hour of the day. It is a page of its own, without the profile header, in colours that differ per year, and ends with **Year on Opnshelf**. It is always computed from the current Shelf, follows Shelf privacy, and has a public link plus a portrait **image card** when the Watches are public. Top movies rank by the User's own Rating, then by Watches. The running year is shown as far as it has got; profiles link to the previous year throughout January.
_Avoid_: Wrapped, Rewind, Year in Pixels, yearly recap (that is the private, saved **Watch Recap**)

**Year on Opnshelf**:
The part of a **Year in Review** that covers everyone: how many Users watched how many movies and episodes in that calendar year (UTC), and the shows and movies with the most viewers. It counts public Watches only, and ranks a title only when at least two Users watched it. Shown under the heading "Meanwhile on Opnshelf".
_Avoid_: global stats, community stats

**Notification**:
An optional email or Mobile App push message about a watchlisted title's release, a new season of a followed show, new movies and shows in a weekly digest, or a weekly, monthly, or yearly **Watch Recap**. Email categories start enabled with a verified delivery address; Mobile App push categories start after device permission. Users manage delivery and categories in Settings → Notifications on both clients; there is no in-app notification inbox. Each category email includes an unsubscribe link that requires no sign-in and disables only that email category after confirmation. Weekly digests and alerts covering several titles open a **Notification Collection**; single-title alerts open the title directly. Registered Mobile App devices also receive push-only sync health Notifications when Trakt Sync or Popfeed Sync has a run error or needs reconnecting. These open the integration and are sent once per failure: a run error only after it has persisted for 15 minutes, a needed reconnection right away (also when it follows an earlier error warning). A successful run, a reconnect or a manual retry ends the failure, so a later one warns again. Recovery, pause and deliberate disconnect suppress pending sync warnings. The account-wide **Sync errors and disconnections** switch in Settings → Notifications in the Mobile App controls this push-only delivery, including queued warnings. It starts enabled, requires a registered mobile device, and is preserved across device registration and token refresh. OS notification permission is also required; media category switches do not apply.

**First Watch Email**:
The single email a new User gets when they have no Watch a day after Opnshelf first has their verified address. It links to movie search, suggests a few well-known and trending titles, and offers **Letterboxd Transfer** and every **Integration**. It is on by default, sent at most once per User, and has its own unsubscribe link. It is skipped once a Watch or **Watching Check-in** exists, a Letterboxd Transfer is writing or complete, or an **Integration** is active or has synced before, and when every Notification email category is off.
_Avoid_: Newsletter, onboarding sequence, Notification (that is media, sync health and Watch Recap delivery)

**Shelf**:
The collection of media items a user has marked as watched or tracked. Its dated
timeline view renders one card per **Watch**, so rewatches appear as separate
cards under their respective watch dates. Date sections are labelled Today,
Yesterday, or with a full calendar date in the viewer's timezone; every Watch
card repeats its full date and time without a timezone abbreviation.

**Watching Check-in**:
A temporary status for a movie or episode a User is watching now. Each User
can have one active check-in. Completion logs one Watch dated at the scheduled
end, or at the first manual completion request if finished early or without a
known runtime.
Cancelling or replacing a check-in before completion logs no Watch. The
profile and Activity Feed show active check-ins according to Shelf visibility.

**Watch**:
A single logged instance of a user watching a media item — a tracked record with watched status and an optional watch date and time. Correcting or clearing that date preserves the same Watch. Only a **movie** or an **episode** is Watched: a show or season is tracked through its episodes, so it has an **episode Watch count** but never a Watch count of its own, and no surface states one for it. Rewatches are distinct Watches (no uniqueness constraint per user+item, so watching the same episode twice produces two Watches); an item merely added to a watchlist is **not** a Watch. An undated Watch belongs on the Shelf but not in date-based Activity or statistics; **No date** is the canonical user-facing wording for one, on every surface and in every picker. Counts of dated "watched" activity (the profile activity graph, "Added this month", Watch Streak, most-watched show) count Watches, not distinct titles, and are reckoned in the **Watcher's own timezone** — the same definition powers both the public profile and the private dashboard.
_Avoid_: View, log entry (a watchlist add is a separate, un-watched state), play, watch entry (both were user-facing wording for a Watch; "Remove all watches?" is the copy), Undated (as user-facing copy), Unknown date, Sometime

**Added this month**:
The number of movie and episode Watches dated in the current calendar month in the Watcher's timezone, including rewatches. This counts when the media was watched, rather than when the Watch was added to the Shelf. Watches with **No date** do not count.

**Watch Streak**:
The current number of consecutive calendar days with at least one dated movie or episode Watch, in the Watcher's timezone. A streak ends today or yesterday, allowing today to be completed; a missed full day resets it to zero. Rewatches count, multiple Watches on one day count as one day, and Watches with **No date** do not count.

**Longest Watch Streak**:
The largest number of consecutive calendar days with at least one dated Watch, in the Watcher's timezone, ignoring future dates. Unlike **Watch Streak** it does not reset after a missed day. It is the count behind the Watch Streak **Achievement**.

**Achievement**:
A named milestone track on a User's profile with ordered **Achievement Tiers**: Movies, Episodes, Seasons, Watch Streak, Reviews and Ratings. Movies and Episodes count different titles, so rewatches add nothing. Watch-based Achievements follow the visibility of the Shelf; the ones for Reviews and Ratings are always public. Shown on their own page as a shelf of disc cases, one per tier; the profile shows the newest unlocks.
_Avoid_: Badge, trophy, award, medal

**Achievement Tier**:
One threshold within an **Achievement**, with its own name, such as Projectionist for 500 different movies. Reaching it **unlocks** it: the unlock is stored once and stays when the Watches, Reviews or Ratings behind it are removed. An unlock from history that existed before Achievements has no date.
_Avoid_: Level, rank, stage

**Most-Watched Show**:
The show for which a user has the most logged episode-Watches (rewatches included), ties broken by most recent Watch. Shown as the personal headline stat on a profile.

**Onboarding**:
The first-run setup a user completes _after_ account creation and email verification: welcome → profile (display name, avatar) → timezone and watch-country preferences → **My Services** → optional mobile and email notification preferences → optional **Integrations** (Trakt Sync and Popfeed Sync in one step) → follow suggestions → add watched Media Items → done. The watched-Media-Items step presents the same mixed deck on both clients: 14 all-time recognizable movies and shows, ranked by TMDB vote count, plus 6 titles trending that week. Skipping a card makes no change. Marking a movie watched adds one undated Watch. Marking a show watched adds an undated Watch for each aired episode. The step is skipped when Watch history is already coming from an **Integration**: Trakt Sync or Popfeed Sync bringing Watches into Opnshelf. Gated by `needsOnboarding` and ended by `onboardingCompletedAt`. It does **not** include Signup (which creates the account) or Email Verification (which precedes it and is its own gate). The same step sequence is the target on both web and mobile. It is followed by the **Welcome Tour**, which is a separate thing.
_Avoid_: Signup, registration, sign-up flow (those create the account; onboarding is the post-verification setup), Welcome Tour (that comes after, over the live UI)

**Welcome Tour**:
The one-shot orientation that runs after **Onboarding** by walking the user through the real app: **Discover**, **Social**, **Up Next** and **Shelf**, plus a client-specific tail — long-press quick actions and shake-to-feedback on the **Mobile App**, the ⌘K palette and its feedback dialog on the **Web App**. The orientation steps are the same on both clients because the routes and names already are; only the tail differs. Authed-only. Seen-state is an int version per client, stored on the User, so bumping a version replays that client's whole tour and it never replays on reinstall. Skip is on every step and counts as completed, and a Settings entry re-runs it. See ADR 0024.
_Avoid_: Onboarding (that's the account-setup wizard that precedes it), tutorial, walkthrough, product tour, coach marks

**Tour Step**:
One stop on the **Welcome Tour**: navigate to a surface, then explain one thing there. A Step anchors to a structurally stable element — a page header, a tab entry, a section header — never to content, so it behaves the same on an empty account as on a full one. A Step with nothing to anchor to (shake, which is a gesture rather than a control) shows its card unanchored, as does a Step whose target has not appeared before its timeout.
_Avoid_: Spotlight (the dimmed cutout is one part of a Step, and bare "Spotlight" collides with **Discover** and with the macOS feature), coach mark, tooltip (that's the Radix hover component), slide, page

**Trakt Sync**:
An **Integration** for the optional ongoing transfer of a User's chosen Watch history, Ratings, custom Lists, watchlist, Favorites, Notes, Library Items and Reviews from Trakt to Opnshelf, from Opnshelf to Trakt, or in both directions, as selected by the User.
_Avoid_: backup (does not describe synchronization)

**Integration**:
An optional ongoing sync between a User's Opnshelf records and another service, such as Trakt, Popfeed or Bingers, managed from the **Integrations** settings section. Every Integration follows the same rules for direction, record links, conflicts and Needs attention.
_Avoid_: Connection (the social term), Import (retired one-time copy)

**Letterboxd Transfer**:
A one-time copy of a User's Letterboxd history into Opnshelf from an uploaded account export: diary entries become dated **Watches**, films only marked watched become Watches with **No date**, and Ratings, Reviews, the watchlist and Lists follow. The User sees a preview, resolves films that could not be matched and confirms before anything is written; existing Opnshelf records are kept, and no **Bluesky Cross-post** or **Blog Mirror** is created. It is not an **Integration**: nothing stays linked and later changes on Letterboxd are not followed. Found under Settings → Integrations as a one-time transfer on both clients.
_Avoid_: Letterboxd Sync (nothing is kept in sync), Import (retired with the Trakt Import), Letterboxd Integration

**Popfeed Sync**:
An **Integration** that syncs a User's Watches, Ratings, Reviews, Lists and watchlist with the Popfeed records in their own AT Protocol repository, from Popfeed to Opnshelf, from Opnshelf to Popfeed, or in both directions.

**Bingers Sync**:
An optional inbound **Integration** that brings representable movie **Watches**
and **Ratings** from Bingers into Opnshelf. Aggregate rewatches and episodes
without verified coordinates remain in **Needs attention**. Requires Bingers API
access on a Legend or Icon subscription. Distinct from **Sync Watches**.

**Atmochi**:
A User's virtual pet from atmochi.pet, another AT Protocol app. Opnshelf reads its public record and never writes one. A User can show it on their **Profile** by turning it on beside their social links; it is off by default. It appears as a still picture with its name and links to the User's room on atmochi.pet. Not an **Integration**: nothing is synced.
_Avoid_: Pet (on its own), avatar, companion

**Activity**:
A single item in the followed-users feed — a followed user's **Watch** (movie or episode) or **Review**, surfaced to the people who follow them. Not a separately stored entity; it is a projection over Watches and Reviews, ordered by when the action happened.
_Avoid_: Event, feed post

**Activity Feed**:
The reverse-chronological stream of **Activities** from Users the authenticated user follows, optionally filtered by **Circle**. It is the primary content of **Social**; **Home** shows a short preview of the same feed. Episode Watches by the same User for the same show and calendar day in the viewer’s saved timezone form one expandable bundle, ordered by its latest Watch. A Review by the same User of the same movie or episode on that day shares one card with its Watch, placed by the newer of the two; each Review joins at most one Watch. Reviews of a show or season, and of an episode inside a bundle of several Watches, keep their own card. Social uses Today, Yesterday, and weekday-with-date headings in that timezone, which stay visible while scrolling; cards under them show only the time, and Home preview rows name the day themselves. Bundles are formed before pagination so counts include the whole day; rewatches remain distinct Watches within a bundle.

**Person**:
A cast or crew member sourced from TMDB — actor, director, writer, composer, etc. — not just actors. Has a TMDB person id and a detail page at `/people/{id}/{name-slug}`. A Person is **not** an opnshelf account holder; see _User_. In the ⌘K palette, Person results appear under the **Cast & Crew** heading (not "Actors", since the set includes directors and crew).
_Avoid_: Actor (too narrow — excludes directors/crew), User (an account holder, a different entity)

**User**:
An opnshelf account holder, identified by DID and handle, with a profile at `/profile/{handle}`. Links made to be shared name the User by DID instead, so they keep working after a handle change. Found via social people search. In the ⌘K palette, User results appear under the **People** heading. Distinct from _Person_ (a TMDB cast/crew member with no opnshelf account).
_Avoid_: Person (reserved for TMDB cast/crew), Member

**Handle**:
The domain-shaped name a User signs in with and is known by, and the only word sign-in surfaces use for it. A Handle created through Opnshelf signup is hosted by Opnshelf; a User may instead sign in with a Handle they already own elsewhere, including a Bluesky one, which sign-in offers as an alternative and never states as a requirement. Distinct from the *username*, the single label a User picks at signup, which becomes the first part of their Handle. A User cannot change their Handle inside Opnshelf. Entry surfaces name the protocol at most once, in the helper text on the already-have-one path; everywhere else the word is just "handle".
_Avoid_: AT Protocol account, Bluesky account, Atmosphere account (each implies a prerequisite a User does not need, and the last two are untrue of Opnshelf-hosted Handles), DID (the stable identifier behind a Handle, not the thing a User types)

**Provider Sign-In**:
Signing in or creating an account with an outside identity provider — Google or
Apple — rather than with a **Handle**. It establishes who someone is; it never
replaces **Core Opnshelf Access**, which the PDS still grants separately
afterwards. Native on the **Mobile App** wherever the operating system offers a
credential, browser-based everywhere else (ADR 0027).
_Avoid_: Social login (these are identity providers, not social graphs), SSO
(means one sign-on across one organisation's apps, which this is not), OAuth
(Opnshelf's own PDS authorization is also OAuth — they are different legs of the
same signup)

**Recent Account**:
An account this device or browser signed in to lately, offered on the login
screen under "Continue as" so a User whose session ended does not retype their
**Handle**. Up to three, newest first, kept after sign-out and expiry, removed
by the User or when the account is deleted. It stores only public profile
fields and how the account last signed in (Handle, Google or Apple), and grants
nothing: tapping one starts that same sign-in.
_Avoid_: Saved login, remembered session (no session or credential is kept)

**Provider Identity**:
A provider paired with the stable subject identifier it assigns a person. It is
the only thing account matching uses — email is never matched on, and Apple may
supply a relay address anyway — so the same human signing in with Google and
with Apple holds two separate accounts with two separate **Handles**.
_Avoid_: Linked account (that is a Provider Identity attached to an account that
already exists), provider account

**Identity Token**:
The signed, short-lived assertion a provider issues about a **Provider
Identity**, which Opnshelf forwards to the PDS as proof of who someone is. Not a
credential for calling the provider's own API.
_Avoid_: Access token (that calls the provider's API and proves nothing about
identity), id_token (wire spelling)

**Pending Registration**:
Someone a provider has verified who has not yet chosen a **Handle**. Short-lived,
and abandoned by doing nothing. No account, DID, or repo exists yet, so there is
nothing to clean up.
_Avoid_: Pending signup, half-registered user (nothing is stored against a user
that does not exist yet)

**Handle Picker**:
The screen where a **Pending Registration** becomes an account by choosing a
username. It is the only step of **Provider Sign-In** a new person sees, and the
reason a provider-supplied display name is never needed — **Onboarding**
collects the display name a few steps later.

**Core Opnshelf Access**:
Permission to use Opnshelf-owned capabilities and records. A User grants this access when signing in; capabilities owned by another ecosystem require **External Integration Access** when the User chooses them.
_Avoid_: Full access (incorrectly suggests access to unrelated AT Protocol services), basic access (undersells write access)

**External Integration Access**:
Permission for one optional ecosystem outside Opnshelf, enabled and disabled independently for a User across all devices. Declining or disconnecting one integration leaves **Core Opnshelf Access** and every other integration unchanged.
_Avoid_: External publishing access (incorrectly combines independent ecosystems), add-on scope (implementation language)

**Device**:
One place a User is signed in from: the app on a phone or tablet, or a browser profile on a computer. A User has at most one Device per install per account, so signing in again from the same install takes over the existing Device instead of adding a second one. A Device is not a physical machine — two browser profiles on one laptop are two Devices, and clearing browser storage produces a new one. A User revokes a Device from the **Devices** settings surface; revoking ends that install's **Core Opnshelf Access** and leaves every other Device signed in, and it never changes **External Integration Access**, which is per-User across all Devices.
_Avoid_: Session (the entity a User manages is the Device), Connected device (collides with **Connections**), Token, Login, Client

**Home**:
The personal landing surface (dashboard): your shelf summary, up-next, and a short preview of the **Activity Feed**. One name across web and mobile — the web route was historically `/dashboard`.
_Avoid_: Dashboard (retired as a label — the canonical word is Home)

**Prompt**:
A dismissible card on **Home** that asks for one optional action and renders nothing when it does not apply. Examples include turning on notifications and leaving an **AT Store Review**.
_Avoid_: CTA (names a button, and every button on the site is one), Banner (that is the site-wide strip), notification, nag

**Banner**:
The slim full-width strip directly below the header, carrying one site-wide message on every page. Today it carries **Trakt Sync** catch-up progress while the first comparison runs or more than one batch of records is still waiting to transfer. Distinct from a **Prompt**, which appears only on **Home** and asks for an action.
_Avoid_: Prompt (that is the Home card), toast, notification, alert

**Home-Screen Widget**:
A home-screen widget on Android and iOS, placed by the user from the system widget picker, that renders the signed-in user's 30-day profile activity graph plus its total Watch count. It shows the signed-in user's own graph only — never another user's — and deep-links to that user's **Profile** on tap. When signed out it shows a sign-in placeholder that opens the login screen. It is the only thing called a "widget": the in-app profile/dashboard component it mirrors is just the *activity graph*, never a widget, despite the historical slang.
_Avoid_: Home widget (collides with **Home**), activity widget (collides with **Activity**), shelf widget (it renders the activity graph, not **Shelf** contents)

**App Shortcut**:
An action provided by the iOS **Mobile App**, available in Apple Shortcuts and through Siri. Actions open **Up Next**, Search, the **Watchlist**, or the **Pick for me** chooser, optionally with a time budget and media type. Adding to the Watchlist resolves a title or supported link and requires confirmation in the app. Private actions respect sign-in, email verification and **Onboarding**; no action creates a Watch or silently adds a Media Item.
_Avoid_: Voice Watch (the action does not log a Watch), Recommendation (the action only opens Pick for me)

**Keyboard Shortcut**:
A key or key combination that acts on the **Web App**: ⌘K or Ctrl+K for search, ← and → between neighbouring seasons, episodes and Calendar pages, ⌘Enter or Ctrl+Enter to save or send from a dialog, and ? for the overview listing them all. Shortcuts that are a single character can be turned off in that overview, per browser. The **Mobile App** has none. No Keyboard Shortcut creates a Watch.
_Avoid_: Hotkey (the library's word), App Shortcut (that is the iOS action)

**Social**:
The shared social hub on the **Web App** and **Mobile App**, bringing together the **Activity Feed**, finding Users to follow, and **Circles**. Its primary content is the Activity Feed; finding people is the primary content for a User who follows nobody.
_Avoid_: Activity or Connections (as names for the whole hub), Network

**Find people**:
The supporting page within **Social** for finding Users to follow, with access to the signed-in User's **Following / Followers** lists. Distinct from **Discover**, which is for Media Items.
_Avoid_: Discover (reserved for media discovery)

**Connections**:
The capabilities within **Social** for finding Users to follow and organising followed Users into **Circles**. No longer a separate top-level destination; distinct from the **Following / Followers** lists.
_Avoid_: Friends (there is no mutual-friend relationship), Network

**Following / Followers**:
The list of Users a given User follows / is followed by. Canonically rendered on that User's **Profile** (a single shared list component), reached from the profile's follower/following counts. On your own Profile the rows carry manage affordances (unfollow, add-to-**Circle**); on others' it is read-only. Counts shown on a Profile are that User's own totals — never derived from the items in a followed list.
_Avoid_: Connections (broader than either list)

**Circle**:
A private, personal, named grouping of Users you follow — used to filter your Activity Feed (e.g. see only "Family" or "Cinephiles" activity). Visible only to its owner; **not** a PDS record (it is local-only view state, never federated). Membership requires an active Follow and is dropped when you unfollow. A followed User may belong to many Circles. Distinct from a _List_ (media curation) and a _Format_ (Library axis).
_Avoid_: Category (retired — overloaded), List (reserved for media curation), Friend Group, Group (too generic), Friend (opnshelf has no friend/mutual-follow concept — you group Users you **follow**)

**Discover**:
The surface for finding Media Items and rediscovering tracked titles through Featured Content. It includes keyword search and discovery sections such as trending, similar titles, and titles surfaced from the people you follow; Search is one capability of Discover, not a separate destination.
_Avoid_: Search (now a sub-capability of Discover, not its own surface), Explore

**Featured Content**:
An Opnshelf-owned editorial selection of movies, shows, or seasons, each highlighted by an admin with a message explaining why it matters now and an optional source link. Each selected Media Item and its editorial message is a featured entry. A show and one of its seasons are distinct Media Items and may both be featured. The selection appears in Discover for all visitors, including those who have already tracked the Media Item.
_Avoid_: Pick (reserved for Pick for me), Announcement (suggests a separate news entry), Notification Collection (reserved for saved selections from release Notifications)

**Library**:
The umbrella term for everything a user **owns** — physical or digital copies of films. Not a stored entity (mirrors _Shelf_, which is the umbrella over Watches). Distinct from a _List_: a List is curation ("want to watch", "favorites"); the Library is ownership ("I own this, in this format"). Replaces the issue-era word "Collection."
_Avoid_: Collection (retired — too easily confused with _List_), Shelf (reserved for watched/tracked items)

**Library Item**:
A single stored record meaning "this user owns this film in this Format." The same film owned in two Formats is two Library Items. Optionally belongs to a _Box Set_.

**Format**:
The medium a film is owned in — e.g. Digital, Blu-ray, Blu-ray 4K, DVD. The organising axis of the Library. Renamed from the issue's "Category" (which is dangerously overloaded — genres, nav, content categories).
_Avoid_: Category (overloaded), Edition

**Box Set**:
A named grouping of Library Items within a user's Library (e.g. "The Lord of the Rings Trilogy"). A subdivision of the Library, not of a List.

**Mobile App**:
The iOS and Android native clients — one product on two platforms, installed from a **Store Listing**. Distinct from the **Web App**, which needs no install. "The app" bare is banned: it collides with Opnshelf the product (see **AT Store Review**) and with the Web App.
_Avoid_: The app (bare), native app, phone app (it runs on tablets too)

**Web App**:
The browser client at `opnshelf.xyz`. Reaches every platform without an install, and is the only client a signed-out visitor can use.
_Avoid_: The app (bare), the site, the website, desktop app (it runs on phones too)

**Store Listing**:
The public App Store or Google Play page for the **Mobile App**, and the destination of every download link on the **Web App**. A visitor may leave a star rating there; that belongs to Apple or Google and is not a **Review**, a **Rating**, or an **AT Store Review**.
_Avoid_: App page, download page (that would be a Web App route, not the store's)

**Staging**:
The deployed environment that runs unreleased code, at `staging.opnshelf.xyz` with its API at `api.staging.opnshelf.xyz`. A Railway environment in the `opnshelf` project, deployed from the `develop` branch, with its own Postgres and its own Tab instance, which follows only accounts hosted on `opnshelf.social`. It shares the production PDS, so its writes are real public records (see ADR 0021).
_Avoid_: Test environment (suggests writes are fake — they are not), dev (that's your machine)

**Update Channel**:
The EAS Update channel baked into a mobile binary at build time, which decides
which OTA updates it accepts: `development` for the dev client, `preview` for
**Staging**, `production` for store builds. Distinct from a store track (Play
internal/closed/open testing, TestFlight), which decides who can install a
binary. Only `production`-channel builds ever go on a store track (ADR 0021).
_Avoid_: Release channel (the retired Expo classic term), track (that's the store side)

**Open Testing**:
Play's public beta tier. Its `eas.json` track id is `beta`, not `open` - and
`alpha` is closed testing, not open. Getting these two backwards publishes to
the wrong audience. Unused: releases go straight to the production track behind
a **Staged Rollout** (ADR 0021).
_Avoid_: Beta (ambiguous between the track id and the tier), alpha (that's closed testing)

**Staged Rollout**:
The fraction of Play users a production Android release reaches, set by
`rollout` in `eas.json` (0.1) and only honoured when `releaseStatus` is
`inProgress`. Ramping it up and halting a bad release are both manual Play
Console steps. Apple's counterpart is **phased release**: a fixed seven-day
automatic ramp, chosen at submission rather than set as a number (ADR 0021).
_Avoid_: Percentage rollout (that's a feature flag), promotion (that's moving between tracks)

**Staging Account**:
The separate opnshelf account used only on **Staging**, kept apart from the production account because Staging writes real records to the shared PDS. It is the only user in Staging's Postgres, which is why Staging's Tab tracks a single repo.

**Shelf privacy**:
The account-wide choice between Public and Private for movie and episode
**Watches**. Changing it moves existing Watches as well as changing where new
Watches are stored. Other data categories retain their own visibility.
_Avoid_: private account (other categories can remain Public).

**Privacy Alpha**:
The evolving Public/Private controls for **Shelf**, **Library**, **Notes** and
**Lists**, available in Privacy settings and onboarding. Public is the initial
choice. Private uses owner-only **Spaces** on compatible PDSs, including the
reference Spaces alpha. Reviews and Ratings retain their existing visibility.
_Avoid_: private account (visibility is chosen by category).

**Private data access**:
The OAuth permission requested as part of choosing Private. Permission alone
does not change visibility, and declining it preserves the previous choice.
_Avoid_: Watch access, Connect privacy, privacy enabled.

**List item note**:
Up to 1000 characters attached to an item in a specific List. The List’s owner
can edit it and anyone who can view the List can read it. It follows the List’s
Data Visibility. A standalone **Note** belongs to a Media Item and follows the
Notes visibility category.

**List default visibility**:
The Public/Private choice applied only to newly created Lists. Existing Lists
keep their individual choice unless the User selects **All Lists** when changing
the default. **Manage individual Lists** opens the per-List visibility controls.

**Sync Watches**:
Refresh the User's Watches from their selected public repository or private
Space, including edits made by other authorized apps. This does not change
Shelf privacy.
_Avoid_: Trakt sync.

**Watch Privacy Migration**:
An account-wide move of movie and episode **Watches** between Public records and
an owner-only **Space**. Its direction is fixed for the lifetime of the migration;
a failed move resumes that migration rather than starting one in the opposite
direction. Interactive Watch changes pause until it finishes.

**Recovery Snapshot**:
A temporary, complete record copy retained during a Privacy Alpha visibility change
so interrupted copy-and-delete operations can be recovered. It is removed when
verified migration and local reconciliation finish, or the account is deleted.
It is not a permanent backup of private content after publication.

## Flagged ambiguities

- **"Activity" (feed) vs "activity graph"**: An **Activity** is a feed item (a followed user's Watch or Review). The "profile activity graph" (`ProfileActivityDayDto`) is unrelated — it is a per-day count of the profile owner's own **Watches**, a contribution-style heatmap. The feed is about people you follow; the graph is about one user's watching cadence.

- **"Review" vs "Rating"**: These are two independent entities. "Rating" is the numeric 1–10 score, one per user per media. "Review" is long-form text (an `xyz.opnshelf.review` record) and carries no score. Either can exist without the other; opnshelf re-associates them on a media page by matching `userDid` + media coordinates.
- **`TAB_URL` on Staging**: Must point at Staging's own Tab, never production's. Tab channels carry no consumer id and share one cursor, so a Staging backend on production's Tab acks events production never receives, and those records vanish from the production index with no error. See ADR 0021.

- **Provider Sign-In vs Core Opnshelf Access**: Both read as "logging in", and
  a provider signup passes through both in a row. **Provider Sign-In** answers
  *who are you*, and is the only part Google or Apple has anything to do with.
  **Core Opnshelf Access** answers *what may Opnshelf do on your behalf*, and is
  granted by the PDS on its own consent screen. A returning user re-does the
  first and, because consent is remembered, usually not the second.

- **Welcome Tour vs Prompt**: Both interrupt on **Home**, and their state rules are opposites on purpose. A **Prompt** is dismissed per device (localStorage, with a cooldown) because a device-scoped ask must not follow you to another screen. A **Welcome Tour** is stamped on the User, so it does not replay on reinstall or after a browser-storage clear. Do not reuse the prompt-slot machinery for the tour.

- **"Top reviews"**: Reviews do not carry a rating, so the old `likeCount DESC, rating DESC, createdAt DESC` tiebreak does not apply as-is. A Review's tiebreak rating, if used, comes from the author's separate Rating for the same media (a join), not from the Review itself.
