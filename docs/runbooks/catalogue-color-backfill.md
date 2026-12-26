# Backfill catalogue colors

No request waits for a poster. Saving a movie or show, or opening one that has no
colors yet, queues the title when its stored palette is missing, malformed or made
from another poster. `PosterColorsService` then downloads the posters one at a time
and stores the palettes, normally within a second. The palette's `poster` key names
the poster it was made from; palettes stored before that key existed are extracted
again once.

The queue is in memory. A title that was waiting during a restart, or whose
download failed, keeps its earlier colors or none until it is saved or opened again.
While the image server hangs, every waiting title takes five seconds.

Older records that are never hydrated again need a one-time backfill before
rolling out the persisted-only Shelf read path.

With Node.js 26 and dependencies installed, supply the intended database's
`DATABASE_URL` through the operator's environment, then run from the repository root:

```sh
node scripts/backfill-catalogue-colors.cjs
```

The command does not load any `.env` file. Running it against a hosted database
requires explicit operator approval. It downloads posters through the existing
color extraction service and updates movie and show records with SQL or JSON NULL
colors in batches of 100. Records without posters are left alone. Concurrent
palette or poster changes are preserved.

The output reports updated records and failed extractions. Failed extractions stay
NULL; a nonzero exit status signals that the command should be retried. Keyset
pagination advances past failures, and reruns skip records already repaired.

## After changing the extraction algorithm

Upserts do not notice a changed algorithm, so existing palettes stay as they are
until you recalculate them:

```sh
node scripts/backfill-catalogue-colors.cjs --all
```

This downloads the poster of every movie and show, one at a time, and also adds
the `poster` key to palettes that lack it. Records keep their current palette
until the new one is ready, and also when the download fails. An interrupted run
starts again from the first record.
