# Development sessions and verification scenarios

Use Node 26 and the repository's pnpm version. Before using a server or device,
run `pnpm dev:status`: it reports owner, worktree, ports and runner liveness.
Codex sessions use `CODEX_THREAD_ID` automatically. Other runtimes should set
`OPNSHELF_DEV_OWNER` to their thread ID; outside an agent it defaults to the
worktree path. Device claims are explicit:

```sh
pnpm dev:device:claim DEVICE_ID
pnpm dev:doctor DEVICE_ID
# After building and installing this checkout's native development client:
pnpm dev:device:record DEVICE_ID
# When device verification is finished:
pnpm dev:device:release DEVICE_ID
```

Claims prevent cooperating sessions from sharing a device accidentally. They do
not replace T3's own device ownership: use `device_list`, `device_open` and the
returned agent-device executable/config/session. Preserve a human-controlled
session. Claims survive crashes. After inspecting ownership, use
`node scripts/dev-session.mjs release-stale-stack ui-scenarios` (or `spaces-local`)
to release your own dead runner. It refuses live runners and recorded live
children. Device claims are released explicitly with `dev:device:release`. Native fingerprints include configuration,
resolved dependencies, modules and plugins; an unknown or changed fingerprint
requires rebuilding/installing before calling native verification complete.
Managed scenario/Spaces runners record the route filenames and generated type
hash after Metro is ready. `dev:doctor` rejects a changed or missing snapshot.
After using an unmanaged Metro, regenerate types and run
`node scripts/dev-session.mjs record-routes` in that worktree.

### iOS ExpoModulesJSI cache after changing Xcode

With Expo SDK 57, an iOS build can fail in `ExpoModulesJSI.swiftinterface` with
`cannot find type '__ObjC::expo' in scope` after an Xcode/Apple SDK change. The
installed JSI build script hashes the Swift compiler version but not the Xcode
build or SDK. Two Xcode versions can share that compiler version and incorrectly
reuse a binary module. See [Expo's matching report](https://github.com/expo/expo/issues/50365).

If this exact failure occurs, invalidate only the generated simulator slice's
stamp, then rebuild with the currently selected Xcode. From the repository root:

```sh
node <<'JS'
const { createRequire } = require('node:module');
const { dirname, join } = require('node:path');
const { rmSync } = require('node:fs');
const expo = createRequire(require.resolve('expo/package.json', { paths: ['./apps/mobile'] }));
const core = createRequire(expo.resolve('expo-modules-core/package.json'));
const jsi = dirname(core.resolve('expo-modules-jsi/package.json'));
rmSync(join(jsi, 'apple/Products/ExpoModulesJSI.xcframework/ios-arm64_x86_64-simulator/.build-hash'), { force: true });
JS
```

Use the normal local iOS build command afterwards. This preserves application
data and installed dependency versions; it does not require disabling precompiled
Expo modules. Repeat the invalidation if switching back to an older Xcode causes
the same failure. A successful build still needs launch and feature verification
on the target simulator.

## Real local stack

This is the default when the operator asks to start the servers, try a branch or
sign in. They test with their own account and data, which the fixtures below
cannot show. A new worktree has no env files, so borrow the main checkout's:

1. Copy the env files without printing them:

   ```sh
   main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
   for f in backend/.env apps/web/.env apps/web/.env.local apps/mobile/.env; do
     [ -e "$f" ] || [ ! -e "$main/$f" ] || cp "$main/$f" "$f"
   done
   ```

   Web uses either of its two files. When the main checkout has no `backend/.env`,
   or no file for the client you need, ask the operator instead of switching to
   fixtures.
2. `pnpm install --frozen-lockfile && pnpm prisma:generate`, then
   `docker compose up -d` for Postgres, Redis and Tab. Only a new, empty database
   also needs `pnpm --filter backend exec prisma migrate deploy`; check the
   `DATABASE_URL` host first, as `AGENTS.md` describes.
3. Start the clients the operator needs, each as its own background process:
   `pnpm dev:backend` (3001), `pnpm dev:web` (3000), `pnpm dev:mobile` (8081).
   When another worktree holds a port, say which one and ask before stopping it.
4. Hand over once the backend and each client answer from this worktree. Give the
   Web link as `http://127.0.0.1:3000`: `localhost` fails CORS and looks signed out.

Sign-in here uses real accounts, and writes go to the PDS that account lives on.

## Real local PDS

To verify Spaces privacy, OAuth protocol or consent changes, use [the isolated Spaces stack](spaces-local-trial.md).
Its runner exclusively claims the stack during setup/start, records application
PIDs and log paths in `session.json` under its state directory, and refuses to
stop a stack owned by another worktree/thread. `node scripts/local-spaces.mjs status`
shows the last session, including whether it was stopped. A separate
`OPNSHELF_SPACES_STATE_DIR` changes data/log storage, not fixed ports or Docker
ownership. A second stack still needs to wait for the first owner.

## Repeatable client scenarios

Run these against the fixture API only, without resetting a personal account:

```sh
pnpm dev:scenarios web normal
pnpm dev:scenarios mobile sheet-overlap
pnpm dev:scenarios both failed-settings
```

Only one fixture runner can own the fixed ports. Web is at
`http://127.0.0.1:3390/onboarding`, fixture API/controller at
`http://127.0.0.1:3391/__scenario`, and Metro at 8084. The controller resets the
scenario; reload the client to clear cached state. Scenarios include normal,
failed-settings (503), delayed-auth (4.5-second return), sheet-overlap (ungranted
Privacy), migration-running (3/10 records), conflict (409), compact, large-text
trakt-sync-catch-up (Trakt Sync Banner at 40%) and trakt-sync-import (a large
import at 68% with 44 items needing attention, for `/integrations/trakt`).
Open `/settings/privacy` to exercise scope dialogs, individual Lists and progress.

With `pnpm dev:scenarios web` running from this worktree, `pnpm dev:scenarios:check [SCENARIO]`
(default `issue-fixes`) asserts in Chromium that each breakpoint shows exactly one unread indicator in its trigger's
top-right corner and that resizing across 768 px unmounts an open menu. Add `--capture before` (old code) or
`--capture after` for `.ui-checks/<scenario>-<phone|tablet|desktop>-<before|after>.png` at fixed viewport sizes.

The `social-bundles` scenario opens an authenticated Social feed with an eight-episode
bundle, a separate Review, a movie Watch merged with its Review, other Users and shows, and older date sections. Use
`/social` to check expand/collapse and episode links, and Home for compact previews.

The `needs-attention` scenario holds one item for every question Needs attention can ask, plus groups of Watch dates
and Ratings. Use `/integrations/trakt/attention`; choices change the queue in memory only.

The `issue-fixes` scenario starts with Onboarding complete, a configured Trakt
connection with all record types selected, six Up Next shows and two picker
choices. Use `/integrations/trakt` (or the old `/trakt-sync`, which redirects), `/profile/synthetic.test/up-next` and `/pick-for-me`
to verify the chooser and responsive layouts. Picker budgets below 45 minutes
return no choices. Its synthetic titles use one public TMDB image for cache
checks; only those image reads leave the local fixture stack.

Web uses the synthetic account directly. On Mobile, connect the development
client to this Metro first, then open the controller's `opnshelf://auth/complete?session=fixture-only`
link. This development token works only on the local fixture. Never use that
link with a real API. OAuth screens are simulated here: they check native
presentation and navigation, not authorization security. Use the reference
runner and real local stack for protocol/consent verification.

For Android use `adb reverse tcp:3391 tcp:3391` and
`adb reverse tcp:8084 tcp:8084`, then connect the development client to
`http://127.0.0.1:8084`. For compact screens use the Pixel emulator's small-screen
configuration; for large text raise the device's accessibility text size. Restore
these settings after testing. Verify the reported platform and original trigger:
an iOS screenshot does not close an Android-specific regression.

The fixture binds loopback, rejects unexpected browser origins and never proxies
requests to another server. Unknown routes fail with an explicit 404. Data is
in memory. Ctrl-C stops only the runner's child processes. After stopping Metro,
reconnect a retained device to its usual server before handing it back.

The `achievements` scenario shows `/profile/synthetic.test/achievements` as the owner's
shelf, `/profile/alex.test/achievements` as a visitor's, and `/profile/private.test/achievements`
with a Private Shelf. The profiles themselves show the newest unlocks.
Checks announce one unlock, then two, then history from before the feature; each
reload runs one. `/profile/alex.test/achievements?achievement=projectionist` is a shared link.

The `atmochi` scenario gives the synthetic account an Atmochi that is off: turn it on under
`/settings/profile` (Mobile: Edit profile), then open `/profile/synthetic.test`. `/profile/picture.test`
shows one with the longest name and no picture.

The `watch-completion` scenario starts Show 1399 with Episode 1 of its two-episode
Season already watched. Open `/shows/1399/local-fixture-show/seasons/1` and log
Episode 2 or mark the remaining Season watched to check completion confetti.
Reset the scenario before repeating; rewatches must not replay the celebration.

Every scenario accepts the notification email flow in `/settings/notifications`
without sending mail: code `000000` is rejected, any other six digits confirm.

## Authenticated Lighthouse

`pnpm test:lighthouse` builds the production Web App, starts Nitro on loopback
port 3390 and a synthetic API on 3391, and audits Home, Shelf, Up Next, populated
Search and a Show page three times each with mobile browser emulation. Install
the pinned browser first with `pnpm exec puppeteer browsers install chrome`.
On Debian/Ubuntu, `--install-deps` also installs system libraries and requires
root. `LHCI_RUNS=1 pnpm test:lighthouse` is a shorter local smoke check.

The browser uses sibling `web.opnshelf.localhost` and `api.opnshelf.localhost`
hostnames, which Chrome resolves to loopback. The API session cookie is host-only
on the API hostname; the Web hostname gets only the signed-in hint from ADR 0039.
The session is synthetic and accepted only by the fixture. No real OAuth, account,
PDS or database is involved. Data comes from explicit fixture responses and shared
scenario account responses; unexpected requests and writes fail. Public TMDB
image reads still leave this stack. Analytics is disabled for this build.

A custom Lighthouse audit checks the actual measured page's route, profile link
and populated content on every run. Report validation also requires a successful
browser session check and the expected API reads. Those validity checks fail the
local command; performance, accessibility, best-practices and SEO scores report only.
This measures production frontend code with synthetic API latency, not deployed
backend performance, OAuth correctness or native Mobile App performance.

Reports stay in `.lighthouseci/` locally. Lighthouse does not run in GitHub Actions
and has no hosted Railway dashboard. The runner owns a `stack:lighthouse`
development lease and stops its own processes on completion or interruption.
Do not run the UI scenario stack concurrently: it uses the same ports.

## Completion confetti performance

Run `node scripts/confetti-performance.mjs` from the root after installing the
pinned Puppeteer Chrome above. It bundles the actual Web renderer in production
mode and measures setup at 1280×800 with 4× CPU slowdown. It fails above a 50 ms
setup budget, on overlapping bursts, or if the overlay survives cleanup. It also
reports frame intervals when Chromium supplies them; zero frame callbacks means
frame timing is unavailable, not smooth rendering. This isolated renderer test
does not measure the full app, backend, or native performance, and its timing
budget is machine-dependent. It runs locally rather than in CI.

Both clients cap a burst at 64 particles with 25 trajectory samples each and
ignore additional requests until cleanup after 3.7 seconds. Watch mutations take
a synchronous snapshot of the viewer's progress cache; a missing
or invalidated snapshot skips the cosmetic celebration rather than adding a
pre-save request. The optional confirmation read runs only after a successful
Watch and is skipped when confetti is disabled. Mobile uses the native animation
driver; Web animates transform and opacity without a JavaScript frame loop.
These bounds do not guarantee a frame rate on every device. Profile native
release builds on physical target hardware before making an FPS claim.
