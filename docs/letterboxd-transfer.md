# Letterboxd Transfer: the export schema

What Opnshelf reads from a Letterboxd account export, for [ADR 0056](adr/0056-letterboxd-transfer-is-a-one-time-upload.md).
The parser is `backend/src/letterboxd-transfer/letterboxd-export.ts`; its tests
use synthetic rows under the real headers.

Letterboxd does not publish this schema. Its [import format](https://letterboxd.com/about/importing-data/)
is a different contract. Everything below marked **verified** was observed in an
account export made on 2026-11-27. The rest is **assumed** from the public
description of the export and must be checked against a consented export before
it is relied on.

A user gets the export from Letterboxd → Settings → Data → Export your data. It
is a ZIP named `letterboxd-<username>-<UTC timestamp>.zip`.

## Files

| File | Columns | Status | Becomes |
| --- | --- | --- | --- |
| `diary.csv` | `Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date` | verified | A Watch on `Watched Date` |
| `watched.csv` | `Date,Name,Year,Letterboxd URI` | verified | A Watch with No date, when the film has no diary entry |
| `ratings.csv` | `Date,Name,Year,Letterboxd URI,Rating` | verified | A Rating |
| `reviews.csv` | `Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date` | verified | A Review |
| `watchlist.csv` | `Date,Name,Year,Letterboxd URI` | verified | A watchlist item |
| `lists/<name>.csv` | See below | assumed | A List and its items |
| `deleted/diary.csv`, `deleted/reviews.csv` | As their live counterparts | headers verified, rows assumed | Transferred only when the User includes deleted entries |
| `orphaned/diary.csv`, `orphaned/reviews.csv` | As their live counterparts | headers verified | Not transferred |
| `comments.csv`, `deleted/comments.csv`, `orphaned/comments.csv` | `Date,Content,Comment` | verified | Not transferred |
| `likes/films.csv` | `Date,Name,Year,Letterboxd URI` | verified | Not transferred |
| `likes/reviews.csv`, `likes/lists.csv` | `Date,Content` | verified | Not transferred |
| `profile.csv` | Includes `Email Address` | verified | Never read |

A list file is assumed to hold two tables separated by a blank line:

```csv
Letterboxd list export v7
Date,Name,Tags,URL,Description
2026-11-28,Favourites,,https://boxd.it/…,Optional description

Position,Name,Year,URL,Description
1,Knives Out,2019,https://boxd.it/jWEA,Optional note
```

The parser finds both tables by their header names, so a changed version line
does not matter, and a file without those headers is reported as unread.

## What the columns mean

- **`Letterboxd URI`** is the row's identifier. In `diary.csv` and `reviews.csv`
  it is the diary entry (`https://boxd.it/hw77Kj`); a Review and its diary entry
  share it. In `watched.csv`, `ratings.csv`, `watchlist.csv` and
  `likes/films.csv` it is the film (`https://boxd.it/jWEA`). The two never
  match, so a diary entry is joined to its film by `Name` and `Year`. Verified.
- **There is no TMDB or IMDb identifier anywhere.** Verified.
- **`Date`** is the day the row was logged, on Letterboxd's own clock (New
  Zealand time): an export made at 13:31 UTC on 27 November carried
  `2026-11-28`. Verified. **`Watched Date`** is the day the User chose and has
  no time.
- **`Rating`** is 0.5 to 5 stars and is doubled onto Opnshelf's 1 to 10 scale.
  Whole stars are verified; half stars (`3.5`) are assumed.
- **`Rewatch`** is empty for a first viewing. `Yes` for a rewatch is assumed.
  Opnshelf does not read it: each diary entry is already its own Watch.
- **`Review`** is plain text. Letterboxd's `<i>`, `<b>`, `<a>` and
  `<blockquote>` tags are assumed to appear as typed and are converted to
  Markdown. There is no spoiler column. Verified for the header.
- **Deletion** is marked by the folder, not by a column. Verified for the
  headers; no deleted rows were present.

## Still to verify with a fuller export

A list file, a rewatch entry, a half-star Rating, a diary entry without a Review,
a Review without a `Watched Date`, formatted Review text, and rows under
`deleted/` and `orphaned/`.

## Known limits

- **Two different films with the same title and year share one match.** Films
  are grouped by `Name` and `Year`, because diary and review rows carry no film
  link. Choosing a film for that title applies to every row under it.
- **An empty list is not created.** Only list entries become records, so a list
  without films leaves nothing to write.
- **A dated Watch is stored at noon where the User lives**, the same convention
  Opnshelf uses for every other date-only source. Watch History therefore shows
  that time; the transfer invents no other one.
- **A row with an impossible date** (`2026-02-31`) is left out.
- **An export above 300,000 rows** is refused as too large.
- **Ratings and list entries are written through the ordinary Opnshelf
  services.** If the server stops between the repository write and the index
  write, a retry that runs before the firehose has indexed the record can write
  it a second time. Watches and Reviews cannot: they are created at a key
  derived from the Letterboxd row, and a record already at that key is read
  back instead of replaced.
