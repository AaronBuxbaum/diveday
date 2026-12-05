# 20260726-schedule-embed — Embeddable schedule/booking widget

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

[fareharbor-feature-gaps-20260726.md](../../product/archive/fareharbor-feature-gaps-20260726.md)
verified the gap that triggered this slice: FareHarbor's core distribution mechanic is an embed
generator that puts a booking calendar or "Book now" button on a shop's *own* website, keeping the
shop's domain and brand in front of the diver until checkout. DiveDay's public schedule
(then `src/app/shop/[shopSlug]/schedule`, now `src/app/s/[shopSlug]` — ADR
[20260803-public-shop-namespace](20260803-public-shop-namespace.md)) existed only as a DiveDay-hosted page — no snippet a shop could
paste, and, incidentally, no header policy at all governing whether any page could be framed in the
first place.

## Decision

- **Reuse the existing public pages, in a compact mode, rather than building a parallel surface.**
  The schedule and trip-detail pages already carry the safety/capacity-critical booking logic; adding
  an `embed=1` query param that suppresses `ShopPageHeader` chrome and tightens layout padding keeps
  100% of that logic untouched. `PUBLIC_SCHEDULE`'s route pattern already covered both pages, so no new
  route or auth exemption was needed.
- **Deny framing by default, site-wide; allow it only for the schedule/trip pages.** Nothing
  previously set `X-Frame-Options` or a frame-ancestors CSP anywhere, which meant the *entire* site —
  including staff and sign-in pages — was technically framable by any third-party page, a latent
  clickjacking exposure this slice closes as a side effect. `src/proxy.ts` now sets
  `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` on every response
  except the routes `isEmbeddableShopRoute` (`src/lib/accounts/auth.config.ts`) matches — deliberately narrower
  than the public namespace itself: course pages are public but not a supported embed surface, so they
  stay denied.
- **Embed mode always renders the diver-facing view**, even if the visitor happens to be signed-in
  staff previewing the page — an iframe on a shop's external website must never expose the staff
  board regardless of who loads it.
- **Two snippets, not one, because hosted payment pages don't reliably render inside a third-party
  iframe.** Settings → Website embed (`src/app/shop/[shopSlug]/settings/embed/`) offers: (1) an
  `<iframe>` calendar embed for browsing and book-now-pay-later trips, and (2) a plain
  `target="_blank"` "Book a dive" button link for shops that take online payment — the button opens
  the real, unframed page so Stripe's hosted Checkout never has to load inside someone else's iframe.
  This is a known, stated limitation, not a silent gap: the settings copy tells a shop which to use.
  No `<script>`-based widget loader was built; a plain `<iframe>`/`<a>` is simpler, equally
  copy-pasteable, dependency-free, and is what FareHarbor's own basic embed amounts to underneath its
  generator UI.

## Alternatives considered

- **A dedicated `/embed/*` route tree, separate from the public schedule** — would let embed-specific
  metadata and layout diverge further, but duplicates the booking/capacity logic surface area for no
  functional gain over a query param on the existing pages. Rejected in favor of reuse.
- **Solve in-iframe checkout with a `target="_top"` escape on the payment step** — the more complete
  fix (FareHarbor's own Lightframe does something like this via a full overlay), but retrofitting a
  top-level-navigation escape into the existing server-action-driven payment flow is materially more
  engineering than this slice's scope, for a use case (embedded iframe + hosted payment) the button
  link already serves. Deferred; the button-link degrade is the honest interim answer.
- **A JS widget loader (`<script src="...">`)** that injects the iframe/button — marginally more
  "professional-looking" but adds a maintained script surface and a CDN/hosting question for no
  functional benefit over a snippet the shop pastes directly. Rejected as scope creep.

## Consequences

- A shop can now put a live booking calendar or a "Book a dive" button on its own website in one
  copy-paste, with nothing to keep in sync — the snippet points at the same live data every visit.
- The site-wide framing default flips from "unset" (silently framable everywhere) to "denied
  everywhere except two route patterns" — a strict tightening with no legitimate surface losing
  access, since nothing previously depended on being framed.
- The iframe embed is not the right choice for a shop that takes online payment and wants the whole
  flow to stay inside the frame; the settings page states this and offers the button link instead.
  A future slice could revisit an in-iframe payment escape if a shop asks for it.

## Amendment, 2026-08-03

The two framable routes moved to `/s/<shopSlug>` and `/s/<shopSlug>/trips/<tripId>` (ADR
[20260803-public-shop-namespace](20260803-public-shop-namespace.md)). Nothing about the framing
policy changed — `isEmbeddableShopRoute` matches the new patterns, the snippet generator emits the
new URL, and the old ones 308 with `?embed=1` intact, so a snippet a shop pasted before the move
still frames correctly through the redirect. `e2e/schedule-embed.spec.ts` pins exactly that.

## Amendment, 2026-09-02 — the catalogue and its loader

ADR [20260901-diveday-reimagined](20260901-diveday-reimagined.md) (decision 2, slice 13d) replaces
the two snippets with an **embed catalogue** — button, lightbox, calendar, grid, one departure,
courses, QR code, partner link — chosen in Settings → Website embed, and reverses this record's
rejection of a script loader: with one iframe a loader was scope creep; with eight kinds, host-page
colour and face inheritance, auto-height frames and a lightbox sheet, one `public/embed.js` is less
to maintain than eight hand-written snippets. Three things this record decided still hold. The
framing policy is unchanged and now covers the three widget views under `/s/<slug>/embed/*`, which
are embed requests **by path** (`isEmbedWidgetRoute`) so there is no `?embed=1` to forget or smuggle.
Payment still never runs inside someone else's iframe: every card's action leaves the frame
(`target="_top"`), and the lightbox opens the real page over the host site. And every snippet still
works with the loader missing — a button is a link, a framed kind an empty `<div>`. (2026-11-01, #3248: the
lightbox sheet is a native modal `<dialog>`, which replaced the hand-built Tab trap, Escape listener and scrim; Escape
pressed while focus is inside the cross-origin frame closed neither version.) The data
attributes are a contract with every snippet already pasted (`src/lib/public-site/embed-snippets.test.ts`); a
new option is a new attribute, never a renamed one. Two new runtime facts: `qrcode` joins the
dependencies to draw the QR code in the shop's browser from the same target URL (MIT; nothing is
stored for it), and `requestLocale` now honours an embed's fixed language, forwarded by the proxy
as a header, ahead of the visitor's cookie — the cookie cannot reach a third-party frame anyway.

## Amendment, 2026-09-25 — each framed page renders from a segment of its own

`?embed=1` is a query parameter, and a segment's `loading.tsx` cannot read one, so the framed
schedule and trip page streamed into a shop's iframe under their full-page skeletons: the
storefront's identity band in a `max-w-6xl` column, the trip page's centred 528px `max-w-xl` column,
each then snapping to the frame's full-width `px-3 py-4` column when the body arrived (pixel-craft
class 11; K-371, K-382). The proxy is the one layer that reads the query before the shell goes out,
so `src/proxy.ts` now rewrites a genuine embed request (the same exactly-one-`?embed=1` test as
before) onto an internal segment: `/s/<slug>` onto `/s/<slug>/embed/schedule`, a static segment the
router prefers to `embed/[widget]`, and `/s/<slug>/trips/<id>` onto `/s/<slug>/trips/<id>/embed`
(`embedRenderPath` in `src/lib/public-site/embed-routes.ts`). Each segment's page renders the very same page
function with the mode set, and its `loading.tsx` is the frame's shape: the week ledger's rows, or
the trip page's column at the frame's width.

This is not the dedicated `/embed/*` tree this record rejected. There is still one page per surface
and one copy of its booking and capacity logic; the segment is a rewrite target, not a surface. The
browser's URL does not change, so the snippet, the canonical, every link inside the frame and the
2026-08-03 redirects are untouched. What the framing policy decides is still decided by the page
the host framed: the framing exception, the embed header and the request path header all read its
public URL.

On a server started on `127.0.0.1` — every e2e server — the rewrite comes back through the proxy as
a request of its own for the internal path, and its response headers are the ones the browser keeps
(why, and when it does not: "Whether the proxy runs twice" in ADR
20260912-the-public-namespace-refuses-at-the-edge). That pass judges the segment as the public page
it stands for (`embedPublicPath`): the same existence lookup, the same framing exception, the same
public path for the shell, read off the URL rather than off a header the first pass left, and no
second rewrite. Refusing both segments by name, the obvious guard, would on such a server be a 404
for every framed schedule and booking page. A request for either segment in any other shape — without exactly one `?embed=1`, or at a shop spelling no embed request has — is still
a plain 404 in the proxy (`isInternalEmbedRoute`), before any lookup, and `schedule` stays off the
widget list so it is never framable by path alone. In the one shape the proxy passes on, a segment
serves exactly the framed page its public URL serves.

The layout's chrome placeholder no longer paints inside the frame. It holds the header band's height
above every public page, and a frame's real chrome is nothing, so there it was a 57px bar that
vanished and took the frame up with it. The layout sits above both segments and cannot see the
query, but the segments are the frame: each one's skeleton and page render `EmbedChromeCollapse`, a
`<style>` that hides the bar from the static shell until the chrome streams in as nothing.

## Amendment, 2026-11-03 — a frame is where the URL is (issue #2744)

`?embed=1` is deleted, not redirected (Aaron, 2026-11-02; H-20260815-no-legacy). Everything a shop
can frame now lives under one path prefix, `/s/<slug>/embed/`: the four catalogue widgets as before,
the calendar at `embed/calendar`, and one departure's booking page at `embed/trip/<id>`
(`isEmbedRoute` in `src/lib/public-site/embed-routes.ts`). The proxy grants the framing exception, the embed
header and the host's look on that path alone, and rewrites nothing: the 2026-09-25 internal
segments, `embedRenderPath`, `embedPublicPath` and the second-pass handling they needed are gone,
and `embed/schedule` and `trips/<id>/embed` now answer 404. A query parameter that grants framing
can be forgotten on one link and smuggled onto another; a path can be neither, and each segment's
`loading.tsx` is the frame's own skeleton without a rewrite.

The storefront (`/s/<slug>`) and the trip page (`/s/<slug>/trips/<id>`) are never framable, with or
without a query. The trip page and its framed twin render the same `TripDetail`, with `isEmbed` set
by the route file rather than read off the URL, so there is still one copy of the booking and its
capacity check. `TripRef.embed` survives as the action's destination: a booking or wait-list
redirect from the frame lands on `embed/trip/<id>`. `public/embed.js` frames the calendar at its
path and maps a lightbox link (still the real page, so it works without the loader) onto its twin
under `embed/`; no data attribute changed. A raw iframe a shop pasted with `?embed=1` instead of the
loader now shows the storefront with framing denied.
