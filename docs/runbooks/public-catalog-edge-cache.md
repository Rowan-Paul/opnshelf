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
     not http.request.headers.truncated and
     not any(lower(http.request.headers.names[*])[*] in {
       "authorization" "cookie" "proxy-authorization" "range"
       "if-match" "if-none-match" "if-modified-since"
       "if-unmodified-since" "if-range"
     }))
   ```

   Add an explicit **Bypass cache** rule ordered after it for the base scope
   with the entire block above negated. Use the same block in both rules:
   lowercasing matches header names regardless of HTTP version, and truncated
   header sets must always bypass because some names may be unavailable.
   If Cloudflare rejects either expression, leave catalog caching disabled.
   Use the default URL cache key; do not
   ignore query strings or merge paths. Select the edge TTL behavior that
   **bypasses if no origin cache directive is present**. Do not set an edge
   TTL override, status-code TTL override, or Cache Response Rule overriding
   the origin directives. Do not use Railway CDN for this HTML.
3. Two normal anonymous HTML GETs to the same catalog URL should show a MISS
   and then HIT (same Cloudflare data center within TTL). With that entry warm,
   confirm bypass with an HTTP/1.1 HTML GET carrying a synthetic preference
   header spelled `Cookie: catalog_cache_check=1`. Also verify bypass with a
   dummy Authorization header, a separate query-string GET, and a GET
   accepting only JSON. Do not copy real credentials into these checks.
   Separately, verify with a test account that the signed-in UI and user data
   load correctly. A session cookie scoped to `api.opnshelf.xyz` is not sent
   with the document request to `opnshelf.xyz`; a HIT on that credential-free
   document request is expected if the browser restores the session correctly.
   Check that catalog 404s do not
   become cache hits. Keep auth, account, profile and API traffic outside
   this rule. If any bypass test fails, disable the rule and purge its entries
   before proceeding.
4. Monitor Railway Web egress and Cloudflare cache hit/byte metrics for a
   full seven days. Compare with the pre-rollout seven-day baseline; report
   measured savings separately from extrapolated monthly savings.

## Rollback

Before restoring an older Railway Web build, first set a **Bypass cache**
rule for the entire catalog base scope, ordered last, and disable the eligibility
rule. Confirm catalog HTML no longer returns a Cloudflare HIT, then purge
affected catalog URLs before restoring the build. Older builds can emit longer
shared-cache lifetimes, so keep the full-scope bypass in place while they serve
traffic. Re-enable the narrow rule only after the current Web build is live,
after purging affected entries again, and after repeating the rollout checks.
The app still serves catalog pages normally while the shared cache is disabled.

References: [Cloudflare Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/),
[origin header precedence](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/).
