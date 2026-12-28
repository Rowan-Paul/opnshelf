# PRD: Achievements

Issue: [#914: Achievements](https://github.com/Rowan-Paul/opnshelf/issues/914)

Status: Approved on 2026-12-25, including the disc shelf and sharing designs. In
implementation.

## Problem and outcome

The request is one word, so this brief supplies the scope. A profile shows recent
activity: the last 30 days, this month, the current Watch Streak. Nothing on it
reflects what a User has built up over years, or marks the moment they get there.
Achievements add named milestones that unlock, on Web and Mobile.

[ADR 0061](../adr/0061-achievement-unlocks-are-stored-once.md) covers the main
technical choice: progress is calculated, and an unlock is stored once.

## Decided

- An unlocked tier stays unlocked when Watches, Reviews or Ratings are removed.
- Existing history unlocks quietly. Synced and transferred history counts at the next
  check.
- The first version has the six tracks and tiers below. Thresholds can be tuned later
  in the backend.
- Movies and episodes count different titles, so rewatches do not advance a tier.
- A profile may show how many Ratings its User has given.
- Achievements are public on the profile. Those based on Watches follow Shelf
  visibility.

## Vocabulary

`GLOSSARY.md` defines **Achievement**, **Achievement Tier** and **Longest Watch Streak**.

## Achievements in the first version

| Achievement | Counts | Tiers |
| --- | --- | --- |
| Movies watched | Different movies with at least one Watch | 10, 50, 100, 250, 500, 1000 |
| Episodes watched | Different episodes with at least one Watch, specials included | 50, 250, 1000, 2500, 5000, 10000 |
| Seasons completed | Seasons with every episode aired and watched, specials excluded | 5, 25, 50, 100, 250, 500 |
| Longest Watch Streak | Days in the longest run | 3, 7, 14, 30, 100, 365 |
| Reviews written | Reviews | 1, 5, 10, 25, 50, 100 |
| Ratings given | Ratings | 10, 50, 100, 250, 500, 1000 |

Names, in tier order:

| Achievement | Tier names |
| --- | --- |
| Movies watched | Opening Night, Regular, Matinee Idol, Season Ticket, Projectionist, Cinematheque |
| Episodes watched | Pilot, Just One More, Prime Time, Showrunner, Syndicated, Never Off Air |
| Seasons completed | Season Finale, Box Set, Back to Back, Completionist, The Archive, Final Cut |
| Longest Watch Streak | Three-Night Run, Full Week, Fortnight, Monthly Pass, Long Run, Every Single Day |
| Reviews written | First Word, Columnist, Critic, Front Page, Byline, Critic at Large |
| Ratings given | First Impression, Tastemaker, Strong Opinions, Panel of One, The Jury, Final Verdict |

The tiers are estimates and have not been checked against real accounts.

### Counting rules

- **Different titles, not Watches.** Rewatches do not advance the movie and
  episode tracks. The label must make this clear, because other profile numbers
  count Watches.
- **Watches with No date count**, except towards the streak. Onboarding and
  Letterboxd Transfer both create them.
- **Only rows with status `watched` count**, as in the profile stats.
- **Seasons, not shows.** A completed show stops being complete when a new season
  airs, so progress would drop without the User doing anything. A finished season
  rarely changes.
- **A season needs a complete catalogue.** Its stored episode count must match
  the number of stored episodes, and every episode must have an air date in the
  past. This is stricter than `getShowProgress`, which calls a season complete
  when the User is caught up with the aired episodes. **Completion confetti** can
  therefore appear before the season counts here.
- **The streak uses the owner's timezone** and ignores future dates, like Watch
  Streak. Changing timezone can change the progress.

## Surfaces

| Surface | Web and Mobile behavior |
| --- | --- |
| Achievements page | `/profile/{handle}/achievements` on both clients: a shelf with one named case per tier, grouped by track. Reached from the profile; no new profile tab. |
| Profile Overview | A Recent Achievements row with the four newest unlocks and a link to the page. Undated unlocks come last, highest tiers first. Selecting one opens its case on the page. On Mobile the row is also on Your profile, which has no Overview. |
| Locked case | Empty. The next one in each track fills as progress grows. |
| Details | Selecting a case opens it in a dialog on Web and a bottom sheet on Mobile, with its cover, requirement, and unlock date or progress. Previous and Next move within the track. |
| Another User's profile | Only unlocked cases. The row is hidden when there are none, and the page says so. |
| Loading and errors | A skeleton of the same size. A failed request hides the row on another User's profile and offers a retry on your own; the rest of the profile still renders. The page always offers a retry. When a refresh fails, your own cached unlocks stay visible and another User's do not, because they may have been hidden since. |

Each track has its own artwork color, defined separately from the interface tokens.
Screen readers hear the name and whether it is unlocked. Motion is removed when the
device asks for reduced motion.

## Unlocking

- One new unlock shows a message with its cover and name. Selecting it opens the case.
- Several at once, for example after a sync, share one summary message.
- Unlocks from history that existed before the feature share one summary message and
  read "Unlocked before achievements arrived".
- Each message appears once per account, not once per device.
- A failed check never blocks or delays saving the Watch, Review or Rating.

## Sharing

The owner can share any unlocked tier, from its details and from the unlock message.
Share uses the existing pattern: the system share sheet, or copying the link in a
desktop browser without one. Nothing is posted automatically.

- **Link:** `/profile/{handle}/achievements?achievement={tier}` on both clients. It opens
  the Achievements page with that case open, as review links open the media page with the review.
  The app already handles `/profile` links.
- **Preview image:** `/api/og` gains an `achievement` parameter and draws the case, its
  disc, the name, the requirement, and who unlocked it. It reads the public API, so a
  made-up or hidden unlock never gets an image.
- **Private Shelf:** Watch-based tiers cannot be shared, because nobody else could open
  the link. Share is replaced by a line that says so. Reviews written and Ratings given
  can still be shared.
- **Hidden later:** if the Shelf becomes Private, existing links show the
  Achievements page without the case. Previews that other sites already stored cannot be recalled.

## Visibility

| Viewer | Public Shelf | Private Shelf, or Watch migration running |
| --- | --- | --- |
| Owner | Everything | Everything |
| Anyone else | Unlocked tiers and their dates | Those for Reviews written and Ratings given only |

The API omits hidden tracks and does not return zeros for them, so a client cannot
mistake private for empty. The check is the existing one: `watchVisibility` is
public and no `WatchPrivacyMigration` exists.

Reviews and Ratings have no Data Visibility setting, so those tracks stay public.

## API

Add `GET /users/:handle/achievements` with `OptionalAuthGuard`. Keep it separate
from the profile response, which Home and every profile page load. It returns stored
unlocks, and for the owner also the current value of each track.

Add `POST /users/me/achievements/check` for the owner. It stores newly reached tiers
and returns the unlocks to announce, marking them as announced in the same statement.
That is what limits a message to one device. If the response is lost, the message is
lost too, but the unlock stays on the shelf. Reading someone's profile never creates
unlocks.

Each track has a stable `key`, `name` and `description`, and its tiers have a stable
key, a name, a threshold, and unlock state. Shared links use the tier key, so renaming
a tier keeps them working. Text and thresholds live only in the backend, so tuning
them needs no Mobile release. Clients use default artwork for a key they do not know.

Watch tracks are left out when the viewer may not see them. Responses are not placed
in a shared cache, so a visibility change applies on the next request.

The queries scan one User's rows through existing `userDid` indexes. Measure them
on a large local account before adding any index or cache.

## Not in the first version

- Push or email Notifications for unlocks, Activity Feed items, leaderboards, and
  comparisons between Users.
- The share of Users who unlocked something, which means little with few Users.
- Playful one-offs, such as ten episodes in a day or a finished Movie Collection.
- Records in the User's PDS, saving the image as a file, and a setting to hide achievements.

## Acceptance and verification

1. A rewatch leaves Movies watched unchanged; a new movie raises it by one.
2. Values just below, on, and above a threshold give the right tier.
3. Removing a Watch lowers the progress and keeps the unlock and its date. Adding it
   again shows no second message.
4. A season counts only when every episode has aired and is watched. An airing
   season, a missing episode, and an incomplete catalogue do not count.
5. The longest streak survives a missed day, handles Watches around local midnight,
   and ignores Watches with No date.
6. Another User and a signed-out visitor receive no Watch tracks for a Private
   Shelf or during a migration, while the owner receives all six.
7. An empty account shows its owner a page of empty cases, and shows others no row on
   the profile.
8. Simultaneous checks from two devices create one unlock, and its message appears on
   one device.
9. Existing history gives one summary message and no invented dates.
10. A shared link opens the right case on Web and in the app, signed in or out. Its
    preview shows the same achievement.
11. A link to a locked, hidden or unknown tier shows the page and claims nothing.
    Its preview image reveals nothing either.
12. Web and Mobile show the same values, inspected in a browser and a simulator.

Run the Web, Mobile, Backend and API client gates from `AGENTS.md`. The change needs
a database migration; test it against a local Postgres. The Mobile part contains no
native code, so it is expected to fit an OTA update.
