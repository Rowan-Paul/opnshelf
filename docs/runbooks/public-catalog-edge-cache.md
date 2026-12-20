# Public catalog edge cache

Web explicitly marks successful anonymous movie, show, and people HTML for a
two-minute Cloudflare cache. Browser and other shared caches receive
`Cache-Control: private, no-store`. The app checks the final response for route
opt-in, HTML, status 200, no response cookie, and no variation other than
compression. The edge must also check the request **before cache lookup**;
origin `no-store` cannot protect a request already served from cache.

## Rollout

1. Deploy the Web change before creating the Cloudflare rule. Check that public
   HTML still returns normally, with `Cache-Control: private, no-store` and no
   unexpected redirects. Cloudflare doesn't forward its dedicated response
   cache-control header; localhost/origin checks can inspect it directly.
2. On the `opnshelf.xyz` Cloudflare zone, create a **Cache Rule**, not a
   zone-wide HTML cache rule. Confirm no existing rule overrides caching for
   this catalog scope. Use this base scope:

   ```text
   (http.host eq "opnshelf.xyz" and
     (starts_with(http.request.uri.path, "/movies/") or
      starts_with(http.request.uri.path, "/shows/") or
      starts_with(http.request.uri.path, "/people/")))
   ```

   Add **Eligible for cache** only when the base scope and all of the following
   constraints match:

   ```text
   (http.request.method eq "GET" and http.request.uri.query eq "" and
     any(http.request.headers["accept"][*] contains "text/html") and
     not any(http.request.headers.names[*] in {
       "authorization" "cookie" "proxy-authorization" "range"
       "if-match" "if-none-match" "if-modified-since"
       "if-unmodified-since" "if-range"
     }))
   ```

   Add an explicit **Bypass cache** rule ordered after it for the base scope
   with the above constraints negated. Use the default URL cache key; do not
   ignore query strings or merge paths. Select the edge TTL behavior that
   **bypasses if no origin cache directive is present**. Do not set an edge
   TTL override, status-code TTL override, or Cache Response Rule overriding
   the origin directives. Do not use Railway CDN for this HTML.
3. Two normal anonymous HTML GETs to the same catalog URL should show a MISS
   and then HIT (same Cloudflare data center within TTL). With that entry warm,
   confirm that an HTML GET carrying only a synthetic preference cookie, a
   separate query-string GET and a GET accepting only JSON do not hit it. With
   a test account, check that its catalog GET bypasses cache, and that its
   signed-in UI and user data remain correct. Check that catalog 404s do not
   become cache hits. Keep auth, account, profile and API traffic outside
   this rule. If any bypass test fails, disable the rule and purge its entries
   before proceeding.
4. Monitor Railway Web egress and Cloudflare cache hit/byte metrics for a
   full seven days. Compare with the pre-rollout seven-day baseline; report
   measured savings separately from extrapolated monthly savings.

## Rollback

Disable the eligibility rule and purge affected catalog URLs. Leave or add the
catalog bypass rule until cache entries are cleared; verify that catalog HTML
does not return a Cloudflare HIT. The app still serves catalog pages normally.
The short TTL bounds retention of HTML referencing bundles from a previous
deployment; monitor those asset 404s around releases and purge catalog HTML
if needed.

References: [Cloudflare Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/),
[origin header precedence](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/).
