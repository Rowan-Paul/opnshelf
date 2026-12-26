# ADR 0057: Pace TMDB requests in the shared client

Status: accepted. Extends [ADR 0041](0041-redis-caches-tmdb-reads-across-restarts.md).

## Context

On 21 December 2026 production logged about 585,000 TMDB 429 responses in
18 hours. A crawler spread over many addresses requests around a hundred
different movie and person pages within a few seconds, then goes quiet. Those
pages are rarely cached, and each cost three TMDB requests or more, so a burst
went far over TMDB's limit of roughly 40 requests per second.

The client made it worse. Nothing paced requests, retries went out inside the
same burst, a `Retry-After: 0` would skip the backoff, and callers waiting on
one failed request each started their own round of retries. Visitors saw 500s on
movie pages, 404s for people who exist, and empty filmographies that shared
caches were allowed to keep.

## Decision

`TmdbHttpClient` sends at most 30 requests per second with a burst of 10,
across all services and including retries. A 429 holds back every request that
has no slot yet. A request that would queue for more than five seconds fails
as rate limited instead. Concurrent readers of one key share its failure as
well as its result.

Movie and person pages read everything they need with one
`append_to_response` request. A show's Season posters are read the same way, up
to 20 Seasons per request, and cached per Season. TMDB does not document
appending `season/N/images`, so a Season whose block is missing is read alone.

The pacer lives in process, like the limits in ADR 0025: production runs one
backend replica.

## Consequences

- A long burst makes uncached pages slower, by five seconds of queueing per
  attempt at most, instead of failing them.
- Signed-in people share that queue with crawlers. Blocking or challenging
  crawlers belongs at the edge, not in this client.
- A second replica doubles the rate; move the pacer to Redis before adding one.
- The movie and person cache keys changed, so the first reads after the deploy
  miss the cache.
- One request must not fill the queue by itself. Up Next reads streaming
  availability at most 50 Shows at a time, and an unfiltered view warms at most
  50 Shows. The first filtered view of a long, uncached queue is slow instead of
  failing.
- **Pick for me** reads titles in random order, six at a time. It starts no new
  reads once the client disconnects, at 15 matches once a second has passed, or
  after ten seconds. The response can't say that a scan was cut short, so one
  that found nothing answers 503 instead of an empty list; clients retry that,
  and the retry goes on from the cached reads.
