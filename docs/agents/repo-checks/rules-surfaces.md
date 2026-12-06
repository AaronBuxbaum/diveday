# The surfaces rules

For `src/app/` and `src/components/`; the rules themselves are in `.claude/rules/surfaces.md`.

## Where things are

- **Public pages** (landing, sign-in): `src/app/`. **Diver-facing shop pages**:
  `src/app/s/[shopSlug]/**` — its own namespace, no auth anywhere in it; path strings come from
  `src/lib/public-site/public-routes.ts`; `/shop/**` is staff, without exception. Old public-URL redirects
  were removed under H-20260815-no-legacy.
- **Where a diver can go**: the header nav in `src/components/PublicShopNav.tsx`, assembled once in
  `src/app/s/[shopSlug]/layout.tsx` and rendered by `src/components/PublicShopChrome.tsx`. Add a
  public destination there, never as a per-page cross-link; the whole header is dropped in
  a frame (`/s/<slug>/embed/**`).
- **Where staff can go**: derive from `src/lib/platform/staff-destinations.ts`, a registry of
  destinations each filed under one **section** — Today, Schedule, Divers, Inbox, Money, Safety, Courses,
  Gear, Settings (ADR 20261001-logbook). It has **two** consumers:
  `src/components/ShopSectionNav.tsx` (the labelled sidebar from `lg` up, the phone tab bar below
  it — Today, Schedule, Divers, Inbox and More) and `src/components/search/CommandPalette.tsx`, the
  shortcut to everything. `staffNavSections` decides which rows a viewer sees (a gated section is
  absent; Courses and Gear only for a shop that teaches or keeps a fleet) and `currentStaffSection`
  is the one answer to "which row is lit". Add a destination to the registry with its section,
  never to a consumer. The sidebar is its own `<Suspense>` boundary in the staff layout, beside the
  page; the tab bar sets `--tabbar-h`, which anything fixed to the foot (toasts, the sticky Save
  bar) stands off. A diver the search finds opens their record, `divers/[personId]`.
  `src/components/ShopIdentityMenu.tsx` holds what is the reader's own: their calendar feed, their
  language, sign out.
- **Bearer-token pages** (`src/app/(token)/waivers/[token]`, `ready/[token]`, `recap/[token]`,
  `verify/[token]`, `reset-password/[token]`, `calendar/[token]`): the URL *is* the capability;
  read [docs/engineering/capability-telemetry-runbook.md](../../engineering/capability-telemetry-runbook.md)
  before touching. Never structured data or telemetry that could carry the token.
- **The four lines every staff page opens with**: one helper, `requireShopSurface` in
  `src/features/accounts/session.ts`: `requireStaffSession()` → the shop row read by `session.user.shopId` (never
  the URL slug) → `notFound()` when it is missing **or** disagrees with the slug → an optional live
  `src/db/accounts/authz.ts` gate → a `?notice=` refusal redirect. Every refusal *throws*; there is no path
  that returns after deciding against the caller, and `src/features/accounts/session.test.ts` pins that. Never
  `return null`, `redirect("/")`, or a bounce to the shop home for a cross-tenant miss — all of those
  are now `notFound()`.
- **Server actions**: a sibling `*-actions.ts` with a file-level `"use server"` (every one in the
  tree today; an inline closure is the exception and names its reason, ADR
  20260803-invoicing-role-gate); `src/app/actions/` only for actions shared across pages. A staff
  mutation is a `defineAction` declaration (`src/features/platform/server-action.ts`), or `defineAnswer` for
  one that answers in place; a page binds ids as one `bound` value, never the shop slug; its notice codes are typed (`NoticeOf`), so its page's
  map fails to compile on a code with no words. A removal that offers Undo lands with an undo
  offer (`src/features/platform/undo.ts`), and its inverse is a row of `src/app/actions/undo-registry.ts`. **Seating a diver** from any surface goes through `src/app/actions/seat-diver.ts`
  and the per-surface table in `seat-diver-surfaces.ts`. "Add a booking" is the departure's add band
  (`/trips/[id]?add=1`) when the boat is known, else the shop home's panel (`/shop/[slug]?call=1`),
  whose picker leads to that band; there is no `/new` route for it (#2737).
- **The schedule builder**: `src/app/shop/[shopSlug]/schedule/board/_components/ScheduleBuilder.tsx`
  + `schedule/board/actions.ts`; mutations in `src/db/trips/trips-schedule.ts`. The add panel is the
  **one place a trip is created**; the retired `/shop/[shopSlug]/trips/new` URL has no
  compatibility route (H-20260815-no-legacy; ADR 20260806-one-trip-create-form).
- **Schedule is one place with two views** (ADR 20261001-logbook): Week (`schedule/board`, the
  departures and the builder) and Crew (`staffing/`, the same week by who is working it), both
  titled "Schedule" under `schedule/_components/ScheduleViews.tsx`, which carries `?week=` across.
  A third reading of the week is a third view there, never a page of its own.
- **A departure is five phases of one clock, plus Edit trip** (ADR 20261117-trip-page-clock,
  amending 20261001-logbook decision 3): `trips/[id]/page.tsx` shows Filling, Getting ready,
  Check-in, On the water or Wrapped up, picked by `?phase=` or, absent it, `clockPhaseOf`
  (`src/lib/trips/trip-clock.ts`, built on `tripPhaseOf`); `?view=edit` is Edit trip. Each phase is a
  panel in `_components/phases/`; the header (`TripHeader`), the strip (`TripPhaseStrip`) and the
  sentence (`trip-sentence.ts`, read through `trip-frame.ts`) are shared by all of them and by
  Gear (`prep/`, the packing list). The strip names the kind of work, never where people are:
  sentences about people aboard, in the water or back come only from recorded roll-call evidence
  and the crew's taps (`boatStageOf`). Roll call (`manifest/`) has a door from Check-in on and on
  every cancelled trip, and sits in More before. Add to a phase, never a sixth surface. A gear form
  redirects to `prep#{PREP_SECTION_ID}`; an About form redirects to the departure with its `form`,
  which opens Edit trip (`trip-notice-views.ts`). **A cancelled departure keeps its Roll call and
  packs nothing**: the roll call is a record of people, the packing list an instruction about a
  check-in that is not happening (dive-domain review 20260920). `print/` composes prep as a
  component for the paper day. Finding which boat an arriving diver is on is Today's arrival
  lookup (`?q=`), never a search on the page.
- **The shop home** is the day's departures, then one "Needs you" list (ADR 20261001-logbook,
  decision 4): `_components/today/DaySpine.tsx` composes them, `DayStation.tsx` is a departure
  card (time, stage pill from `tripPhaseOf`, readiness bar), and every job on the day, at a boat
  or at the desk, ranks in the one list and names its own boat. Its evening state is the settled
  stations (`ClosingStation.tsx`) and the day's takings; there is no act of closing the day. The
  retired `?view=` and `/blockers` compatibility redirects were removed under H-20260815-no-legacy (ADR
  20260827-clearwater-surface-language). A
  departure's **log** is generated from there (`trips/[id]/log`, owner-only).
- **The back-office queues** are **not on Reports** — each sits with the object it is about and
  renders *nothing* when empty: stuck payment operations on the Orders index behind
  `canPersonManagePaymentSettings`; stuck media deletions and owed processor erasures lead Settings'
  "Data" group in `settings/SettingsPage.tsx`. `/shop/[shopSlug]/reports` is the
  shop's own reading of itself and nothing else: the month by default, the year at `?range=year`,
  one segmented control between them, and **no money at all on the year** (ADR 20260908-one-hand,
  decision 6, lever T). The year prints as a 3:2 card at `reports/card`, staff-only.
- **A diver asking for a day not on the board**: one composer, `src/components/DateRequestForm.tsx`,
  behind one action `src/app/actions/inquiry.ts`; staff read them at `shop/[shopSlug]/requests`.
  Never the wait list or the last-minute deal list — those answer "tell me when a seat frees".
- **A dive site's briefing**: written on `dive-sites/_components/SiteFields.tsx`; read on the
  departure page as three beats in `_components/TripDayPlan.tsx` — `TripLookFor`, `TripRoutes`,
  `TripSiteNotes`. Every sentence comes off the site row, uncaptioned; the fit tone
  is one word and there is no canned filler (ADR 20260813-dive-site-briefings-are-the-shops-own-words).
  The field guide is the one exception — a *selection* of catalog species whose words are DiveDay's
  (`src/i18n/marine-life-labels.ts`).
- **Design tokens**: `src/app/globals.css` (semantic only, ADR-0004). **Wrappers**:
  `src/components/ui/` — `form.tsx` (`Field`, `FieldGrid`, `controlClass`, `FormStatus`,
  `FieldErrorFocus`, and `StatusInView`, which `FormStatus` carries), `button.ts` (`buttonClass`),
  `card.tsx` (`SectionCard`, `sectionCardClass`), `tone.ts` (`toneMark`). Readiness words: `src/i18n/readiness-labels.ts` — never spell a status
  inline. Heading levels come from `src/components/ui/typography.ts` (`pnpm check:type-ramp`).
- **Paging a staff list**: `src/components/Pager.tsx` + `offsetPage` in `src/db/platform/paging.ts`. Every
  paged staff list wears it with `words={staffPagerWords(t)}`, and the public reviews archive with
  the diver bundle's words (ADR 20260803-one-pagination-model); keyset cursors (`src/db/platform/cursor.ts`)
  are the one earned exception. A list's **count must share the row query's exact scope** (joins,
  `where`, `having`, `now`), or the pager promises pages that render nothing.
- **Link previews and icons** (`ImageResponse`): every surface that rasterizes at request time —
  DiveDay's own card at `link-card/route.tsx`, the three `opengraph-image.tsx` cards under
  `/recap/` and `/s/`, and `/shop/[shopSlug]/reports/card` — calls `allowSvgRasterization()` (`src/features/public-site/og-rasterizer.ts`)
  first, and so does any new one: `next/image` disables libvips' SVG loader process-wide on first
  use and satori's output is SVG, so without it the card severs the socket mid-stream (ADR
  20260804-og-svg-rasterizer). **A metadata module that imports `next/og` reaches every page entry
  in its segment's subtree**, so one in the *root* segment reaches the whole app — which is how the
  favicon and then the root card each put 3.07 MiB of renderer into every closure in it. The
  favicon and touch icon are committed PNGs now, re-rendered by `pnpm brand:icons` (issue #1361),
  and DiveDay's card is a route handler named by `sharedLinkCardImage` in `src/lib/public-site/site-metadata.ts`
  (issue #1709); `src/app/_og/card.test.tsx` refuses a new root metadata module and holds every card
  to the shared chrome. **Every page that exports an `openGraph` block spreads `openGraphSite`**
  (`src/lib/public-site/site-metadata.ts`): Next merges `metadata` shallowly, so a page-level block *replaces*
  the root layout's. `sharedLinkCard` (`src/lib/public-site/marketing.ts`) is this plus the card image — and the
  card is deliberately *not* inside `openGraphSite`, because a level that names `images` makes Next
  skip that segment's own `opengraph-image.tsx`. Structured data (`JsonLd`) never renders in
  a frame (`/s/<slug>/embed/**`) or on a bearer-token page.
- **Design for a surface that does not exist yet**: read
  [docs/design/design-artifacts.md](../../design/design-artifacts.md) first — the canvas
  argues in pictures, the ADR decides, code obeys the ADR. Reach for a canvas only when a surface is
  significant enough for an ADR; for a component, a form or a copy change, the screenshot script and
  the **design-review** skill answer faster against the real app.

## Semantic tokens only

No raw hex, no palette-scale classes in components (ADR-0004; `pnpm check:tokens`). Next
metadata-file conventions (OG images, icons, manifest) are exempt by design — tokens cannot reach a
Satori bitmap.

## Forms, buttons and panels go through the wrappers

Stacked fields via `<Field>`/`<FieldGrid>`, button-shaped things via `buttonClass()`, controls via
`controlClass`, the bordered panel a page is made of via `<SectionCard>` (and its `loading.tsx`
twin via `sectionCardClass()`). Hand-rolled class strings are how fields fall out of alignment,
button labels drift off-center, and sibling routes one tap apart end up at two different corner
radii. Never pass a `text-<colour>` through `className` to `buttonClass()` — Tailwind emits colour
utilities **alphabetically by token name**, so the override silently loses to the variant's own
colour; that read as an instruction and did nothing at 31 call sites until 2026-08-15, and
`button.test.ts` now fails on it. If you find yourself cancelling a variant's own styles, the
variant is wrong. `SectionCard` has **deliberately no `radius` prop** — one that let each call site
keep its current corner would preserve the drift behind an abstraction. Pages space their sections
with `space-y-10` rather than per-section `mt-*`. See
[docs/design/forms-and-controls.md](../../design/forms-and-controls.md).

## Where a form says what happened

**Beside the form, never in a banner at the top of the page.** Field-level refusals go on the field
(`Field`'s `error` prop, which wires `aria-invalid`/`aria-describedby`); form-level ones go in the
action row (`FormStatus`), with `FieldErrorFocus` to move the cursor to the offending box. A page's
`?notice=` is routed to the form that produced it by `noticeForForm` (`src/lib/platform/staff-notices.ts`);
the page banner is left for what is genuinely about the page.

**And it has to be on screen, or it said nothing.** Putting the outcome in its own section fixed a
confirmation appearing off-screen *above* a reader who saved halfway down, and left the mirror image
open: `PreserveFormScroll` puts them back exactly where they submitted from, so an outcome rendered
below the submit button can land below the fold. `FormStatus` carries `StatusInView`, which brings
it into view **only when it is off screen** — a status that yanks the viewport when the reader can
already read it is worse than one that does nothing — and never for `danger`, whose `FieldErrorFocus`
has the better destination. It waits for three conditions rather than a duration: the status is
something the renderer is drawing (`checkVisibility()`, not a zero-sized rect inside a `<details>`
that has just opened), `PreserveFormScroll` has stamped `SCROLL_SETTLED_ATTRIBUTE`, and the page has
stopped moving. All three were found by measuring: on the diver record's gear group the status read
viewport 138 mid-flight and 748 once the disclosure, the restore and the browser's smooth animation
between them had all landed.

## A new page ships with a `loading.tsx` and `export const instant = true`

That file is the route's `<Suspense>` boundary — what a client navigation into the segment paints,
and what stands in the static shell while the page's request-scoped reads stream in. Shape it like
the body it replaces, in the page's own primitives with `pending` (a `<Pending>` wrapper,
`<ShopPageHeader pending>`, `<SectionCard pending>` cards, `<Bone>` lines), never a spinner. **Never put an `await` above `{children}` in a `layout.tsx`**:
a layout wraps the page, so no boundary can be placed between them, and one request-scoped read
there costs every route beneath it its static shell — put the read in an async child inside its
own `<Suspense>`, with a fallback that holds its height. `next build` fails on a route that breaks
this (`blocking-prerender-dynamic` / `blocking-prerender-client-hook`), naming the component.
`instant = false` survives on exactly one layout, `src/app/shop/[shopSlug]/trips/[id]/layout.tsx`.
The staff shell is no longer the second: its six reads — session, shop row, locale, demo roles, nav
badge, boat link — moved into `_components/ShopChrome.tsx` behind a `<Suspense>` that holds the
bar's height, and its cross-tenant `notFound()` went with them, which is safe because every staff
page gates itself as well (ADR 20260804-instant-navigation; the **instant-navigation** skill).

## Never hard-code a locale, and every rendered date names its zone

Every date, time and money figure formats for the negotiated request locale (`requestLocale`) —
never a literal `"en-US"` (`pnpm check:locale`). Timestamps are stored as UTC instants and
displayed in the shop's own zone, so every date/time render passes `shop.timezone` alongside the
locale. This is not a style preference: `Intl` falls back to the *host* zone when no zone is given,
and every DiveDay server and CI box is UTC, so an omission renders a 7:30 AM departure as 11:30 AM —
plausible, green, and four hours wrong on the screen a diver uses to decide when to leave. A value
with no instant in it says `timeZone: "UTC"` explicitly (`src/lib/time/calendar-date.ts`).
Biome's `timezone` rule enforces the rest ([Now Biome rules](biome.md#now-biome-rules)).

## Copy comes from a message bundle, never a component

Diver copy in `src/i18n/locales/<locale>/diver.json`, DiveDay's marketing and switching pages in
`locales/<locale>/content/<section>.json`, staff copy in
`locales/<locale>/staff/<namespace>.json` (one file per area). `pnpm check:copy` is a full gate over
`src/app`, `src/components` and `src/features`, bar the three files its ratchet names: any hard-coded
copy fails it, including an English fallback behind `||`, `??` or a ternary. **Never add English
(or any language) as a string the user will read outside `src/i18n/locales/`** — every new sentence
lands in *every* locale's bundle in the same change, and a key missing from one locale fails
`pnpm check:locale`. Waiver/medical wording stays English pending H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit. **Any diver Client
Component that reads copy needs `DiverIntlProvider` above it** — without one it throws during the
server render and the page silently degrades to a blank client-only 200;
`scripts/check-intl-providers.mjs` fails on a consumer with no provider in an ancestor segment.
Staff Client Components take words as props (`staffTranslator` is server-side only). See the
**i18n-copy** skill and the i18n rules.

## Every sentence earns its place, or it is deleted

Before writing a string — and every time you read past an existing one — ask whether the reader
would get something wrong without it. Only two kinds survive: one carrying a state or consequence
the surface cannot show on its own, and one that is genuine delight. A caption restating its own
heading, a clause explaining which rule won, a second manual path to what a nearby button already
does, and an apology for a refusal all go — deleted, not shortened, along with the element that held
them. Deleting a key means all three edits in one change: the call site, `en-US`, and `es-ES`. See
the **copy-restraint** skill. Where restraint and accessibility genuinely conflict, build for the
standard user and record the trade in
[docs/design/accessibility-tradeoffs.md](../../design/accessibility-tradeoffs.md) — never a
follow-up, never silence. That licence stops at safety surfaces (manifests, roll call, cert gating,
medical flags), at keyboard reach, and at anything that costs the sighted user nothing.

## Delete says Delete

Every delete is soft (`deleted_at`) and the word on screen is still "Delete" — never Archive,
Deactivate, Retire, Hide or "soft delete", and never a caption explaining which history survived.
A publish toggle is "Hidden", not deleted. The full rule and its exceptions are in the db rules
(`.claude/rules/db.md`) and ADR 20260820-every-delete-is-soft.

## A panel that only renders when something has gone wrong

is photographed through a fact on `/api/test/shop`
(`src/app/api/test/shop/route.ts`, the registry in `src/test/shop-facts/index.ts`), never by seeding the failure into the demo shop:
add it as a named fact in `src/test/shop-facts/index.ts` and a capture beside the surface's calm one. A demo permanently
shouting that four payments are broken is a worse demo. Mutating is safe because each Playwright
worker owns its own database and resets it before every test (`e2e/servers.ts`).

## Every surface gets looked at

A user-facing change is verified by looking at it — `node scripts/screenshot.mjs <path…>` against a
running `pnpm dev`, phone and desktop, light only unless the work is colour (then `--both`) — and by
the **design-review** skill for a significant surface. Its tests are testing.md's six-step list, and a
critical journey keeps its spec (the **e2e-and-visual** skill).
Safety-critical surfaces get a `dive-domain-expert` review.
