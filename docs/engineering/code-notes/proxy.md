# `src/proxy.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## authGateResponse

Route protection at the edge (Next 16 proxy convention; middleware is
deprecated). Server code re-checks via requireStaffSession() — this is
the outer layer, never the only one (ADR 20260824-migrate-staff-auth-to-better-auth), and better-auth's own docs
say so explicitly about `getSessionCookie`/`getCookieCache`: cookie-only
checks are for redirect convenience, not the security decision.

`getSessionCookie` is the cheap, reliable signal — a plain cookie-presence
check with nothing to decode, so "no cookie" means "definitely not signed
in" with no false negatives. `getCookieCache` additionally decrypts the
cached session snapshot (personId/shopId/shopSlug/roles, mirroring what
next-auth's JWT used to carry) for the nice-to-have redirects below, but
that cache expires well before the underlying session does — a signed-in
staffer idle past the cache's `maxAge` will have a session cookie but no
readable cache. When that happens this function does **not** treat it as
"signed out": it lets the request through unmodified and leaves the call
to `requireStaffSession()` server-side, which always re-derives a fresh
session (and warms the cache back up for next time). Denying at the edge
is reserved for the one case that's actually unambiguous — no session
cookie at all.

## reportRefusedQuery

The refused-statement line, bounded — the damper shape `reportStoreFailure`
in `src/lib/platform/rate-limit.ts` already uses.

**Why this branch and not its neighbour.** A stranger reaches this one at
will: the slugs below go to Postgres unfiltered and length-unbounded on
purpose, so `/s/%00` is a statement the server refuses, once per request,
for as long as it is sent. An anonymous GET should not be able to make the
app write without limit. The `error` branch is deliberately left undamped:
`DatabaseUnavailable` alarms at one datapoint in five minutes
(`infra/lib/observability.ts`), and delaying it would blunt the one line
here worth waking somebody for — which is the whole reason
`classifyDatabaseFailure` splits the two. That does leave the *error* branch
unbounded by request rate: pool exhaustion under a flood throws without a
`code`, classifies as alarming, and writes a line per request. That is a
genuine incident and should page somebody, so it is not damped here; the
fleet-wide answer to the flood itself is a platform rate rule.

**Bucketed per `shape:code`, not globally.** A single bucket would let
whoever is sending `/s/%00` hold it open and fold every *other* failure that
reaches this branch into `swallowed`, unreported — a stranger choosing what
an operator can see. Issue #1750 narrowed this branch to SQLSTATE class 22
alone, so the codes that used to make that urgent — `28P01` (our credentials
rejected), `42501` (a revoked grant), `42P01` (a table missing mid-deploy) —
now take the undamped `error` branch below and are never held behind a flood
at all. The bucketing stays because the narrower version of the same thing is
still true: `22021` and `22P05` are different failures, and a flood of one
must not swallow the first sighting of the other. The key is built from two
closed vocabularies and the map is capped regardless, so the bucket count is
bounded whatever arrives.

**The bound is per instance, not fleet-wide.** Serverless instances are many
and short-lived, so a flood spread across them still writes a line each.
This damps one instance's chatter; it is not a rate limit, and the
fleet-wide answer to a flood is a platform rule
(docs/engineering/rate-limiting-runbook.md).

**Priced once, here, so nobody re-derives it.** The line is about 126 bytes,
roughly 152 with CloudWatch's per-event overhead, so on the order of 35M
such requests a month still sit inside the 5 GB always-free allowance. Each
of those requests already costs a Vercel invocation and a Neon read, and the
`vercel_spend` and `neon_compute` ceilings in `src/lib/platform/cost-guardrails.ts`
meet that long first. The bound exists because an unbounded
attacker-triggered write is the wrong shape, not because the bill was large.

`swallowed` keeps the real rate visible through the damping, the same as
`rate_limit.store_failed`.

## refusedPublicRoute

**A public URL that names nothing is refused here, above the streaming
boundary** (ADR 20260912-the-public-namespace-refuses-at-the-edge).

Under `cacheComponents` every public page streams a static
shell first, so the `notFound()` in its body arrives long after a 200 went
out on the wire: a dead booking link, a course a shop deleted, a mistyped
shop slug all answered 200 with a not-found page in the body, and a crawler
read that as a page worth keeping. `generateMetadata` cannot fix it either —
metadata that reads `params` defers to request time and streams in with the
rest. The only layer left is this one, and the embed catalogue above has been
proving it works for one route since before this one generalised it.

**Every dynamic public route, not one namespace.** This shipped for `/s/**`
alone, and the dynamic route outside it — `/switching/<incumbent>`, a surface
DiveDay wants indexed — went on answering 200. Nothing failed
while it did,
because a pathname `publicRouteShape` has no opinion about is passed through
untouched, which is silence by construction. That is now the one thing a new
route cannot do quietly: `src/app/edge-refusal-coverage.test.ts` walks the
route tree and fails on a dynamic public route the shape module does not
recognise.

**What it costs.** One indexed read on `shops.slug` for a shop-level URL or
an unmintable segment under one, two for a URL that names a course, a dive
site or a departure inside a shop — paid on the request path by every diver on every public page, which is
exactly the latency ADR 20260804-instant-navigation set out to avoid. It is
the same read the page itself is about to do a few milliseconds later, so
the *work* is duplicated rather than new; the TTFB is not. If that proves to
matter, the fix is a process-local cache of **positive** shop-slug results
with a short TTL and never a negative one — a shop created a second ago must
not 404 — and it should be measured before it is written.

A switching guide or a feature page costs nothing at all: both are closed
lists this repository holds, so `publicRouteShape` settles them and this
function never opens a database for one.

**What happens when the read fails or hangs.** A throw is not a refusal:
`catch` returns `null` and the request continues exactly as it does today,
because a 404 fired by a database outage would take every live shop off the
internet to fix a soft 404 on dead links. There is deliberately no timeout
racing this read — the page's own render issues the same query immediately
afterwards, so a slow database is slow either way and a race would only buy
a 200 whose body then hangs.

GET and HEAD only. A Server Action posts to the route it sits on, and a
booking that lands on a refusal instead of the page is a lost sale.

**`null` is "serve the page"; an object is "refuse it".** The object carries
the one thing `/_not-found` cannot work out for itself — whether the shop
the URL named is really there — because issue #765 says a diver whose link
died is owed that shop's own refusal and *not* a button to a schedule that
would 404 in its turn. It costs no read of its own: the lookup opens by
resolving the shop slug either way, so it hands both answers back together.
This used to ask a second time, which made a dead URL the most expensive
request in the public namespace — three reads, unauthenticated, for a path
nobody legitimate requests.

`pathname` is the public page being judged: the request's own, or, for an
internal segment a framed page renders from, the page it stands for.

## Refusal headers

Why a refused public path carries the first pass's request headers, and why its response is `no-store`.

Carrying a value off the incoming request is the one place this file does
not overwrite a client-supplied header, so what forging one buys is worth
stating exactly. A *browser* cannot send one: no top-level navigation
carries a custom request header, and no cross-origin `fetch` sets an
`x-diveday-*` one without a preflight this app never grants. Every other
HTTP client can — `/_not-found` is inside the matcher at the bottom of
this file, so `curl` reaches this line directly with both headers set.
This comment used to say only same-origin script could forge one, which is
true of browsers and of nothing else. Blanking the pair on a direct hit is
not the fix: the rewrite pass above *is* a direct hit and indistinguishable
from one, so blanking there is issue #765 all over again.

What it buys is a page the forger is the only reader of. The response goes
back to the client that sent the headers; the one route to a third party
was a shared cache keeping the refusal, and the `no-store` below closes
that. Both readers hold the value to the slug charset
(`shopSlugFromPublicPath`), so the most a forged one can name is a shop of
this app. Why that residual is left standing rather than closed by a
lookup is weighed where the lookup would have to go: the note on
`refusedShopSlug` in `src/app/_components/NotFoundPage.tsx`.

Measured rather than assumed, against `next build` + `next start` on
2026-09-12: the refusal already came back `private, no-cache, no-store,
max-age=0, must-revalidate`, which is Next's own default for a response it
did not prerender, and so did a live storefront. So this line fixes no
observed leak. It removes a dependence: the promise is this refusal's, the
directive was the framework's, and nothing would go red the day that
default changes or a CDN in front rewrites it.

`no-store` rather than the referral cookies' `private, no-store`, and
stamped before them so their stronger directive wins where both apply.

Both passes: where the rewrite comes back through here (see "Whether the
proxy runs twice"), the second pass sees `/_not-found` with `refused`
null, and so does anything that asks for `/_not-found` by name. No 404 in
this product is worth caching.
