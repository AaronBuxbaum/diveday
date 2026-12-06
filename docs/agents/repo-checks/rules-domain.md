# The domain rules

For `src/lib/` and `src/features/`; the rules themselves are in `.claude/rules/domain.md`.

## Where things are

- **Domain logic**: `src/lib/` — capacity in `trips.ts`, dates in `format.ts`.
- **Whether a diver may *buy* a seat vs. *board***: two different gates, deliberately. **Trip
  admission** (`src/lib/bookings/trip-admission.ts`, booking-time — "could this diver ever be cleared?") is
  weaker than **readiness** (`src/lib/boarding/readiness/`, boarding-time — "are they cleared now?"), and
  admission may never refuse someone readiness would clear. Both compose the same effective
  requirement via `getTripSiteRequirement`.
- **Payments and orders** (Stripe Connect): `src/lib/money/payments/` (checkout, connect, invoicing,
  promotions, webhook); order/refund state in `src/db/money/orders/`, `payments.ts`, `checkouts.ts`,
  `refunds.ts`, `stripe-accounts.ts`. Discount codes: shop-wide in `src/lib/money/promo-codes.ts` +
  `src/db/money/shop-promos.ts`; one-trip last-minute deals in `src/features/money/trip-promos.ts`. Both resolve in
  `bookSpot`; Stripe owns the arithmetic.
- **The Today work queue**: `src/features/day/today/today.ts` / `src/features/day/today/today-reader.ts`. `assembleDaySpine` re-files what
  `getTodayWork` ranked; no second detector. The end-of-day close-out composes from Today's own
  readers (`src/features/day/today/closeout.ts`, `src/features/day/today/closeout-reader.ts`) — never a second detector; closing is a
  recorded act, never a gate (ADR 20260804-day-closeout).
- **Notifications**: `src/lib/messages/notifications/` (SES email, SNS SMS, Meta Cloud API WhatsApp);
  `courtesy.ts` picks WhatsApp-or-SMS; delivery/retry state in `src/db/messages/notifications/`. A shop's
  own WhatsApp sender: `whatsapp-signup.ts`, tokens sealed by `src/lib/platform/secret-box.ts`.
- **Offline manifests**: `src/lib/boarding/offline-manifests.ts` + the device store `src/features/boarding/offline/` (encrypted
  IndexedDB); worker `src/worker/manifest-sw.ts`. Two API routes, deliberately not one:
  `api/offline-manifests/upcoming` answers with the whole 48-hour board, `identity` answers
  `{ shop: { slug } }` and nothing else. Both `no-store`; both read through the response types in
  `offline-manifests.ts`, never an inline cast (ADR 20260726-shopwide-offline-manifest-priming).
  The same worker script, registered a second time from `/ready/` with that scope, keeps the
  diver's saved trip-prep snapshot and nothing else (`src/worker/ready-page-cache.ts`,
  `src/lib/boarding/ready-offline.ts`; the snapshot is built by `src/app/(token)/ready/[token]/offline/`); the staff
  registration at `/` never stores one.
- **Dive-site difficulty**: `dive_sites.difficulty_level`, one of three codes
  (`src/lib/sites/dive-site-difficulty.ts`), worded by `src/i18n/dive-site-labels.ts`. Never free text
  (ADR 20260813-dive-site-difficulty-is-a-code). `siteFit()` believes a chosen level outright and
  only falls back to its keyword sniff when there is none.
- **Recurrence**: `src/lib/trips/recurrence.ts` is a pure `seriesOccurrenceDates`; materialization lives in
  `src/db/trips/trips-series.ts` (see the db rules).
- **Retention windows**: `src/features/records/retention/rules.ts` — `RETENTION_DAYS` is the one table a human edits.
- **Course content**: shapes and parsers in `src/lib/training/courses.ts`. A depth in course prose is a
  **marker**, not words: `{depth18}` reads "18 meters" or "60 feet" by the shop's `depth_unit`,
  resolved once per page by `resolveCourseContentDepths` as a lookup into the agency pairs. A
  *broken* marker is refused when the editor saves (`courseDepthPlaceholderIssues`), never rendered
  — shop prose deliberately never touches ICU (ADR 20260814-course-depth-markers).
- **Auth**: `src/lib/accounts/auth.ts` (better-auth + credentials plugin) / `auth-secret.ts` / `authz.ts` +
  `session.ts`; edge layer in `src/proxy.ts`. `/shop/**` is staff-only end to end — there is no
  public-route allowlist any more. The proxy is convenience, not the security boundary.
- **Staff destinations**: one registry, `src/lib/platform/staff-destinations.ts` — path, permission gate,
  badge source, and the nav **section** each destination lights (ADR 20261001-logbook). The nav is
  the sections, by name, always on screen; the search is a shortcut, never the only door.
- **Staff notices**: `src/lib/platform/staff-notices.ts` — `noticeUrl(path, code, extra?)` writes,
  `noticeFromParam` reads, `shopPath(slug, ...segments)` builds. `noticeUrl` percent-encodes every
  value, merges `&bid=`/`&count=`/`&form=`, keeps an existing query and `#fragment`, and normalises
  the code to kebab; `shopPath` escapes each segment, which is what stops a client-supplied slug
  traversing out of `/shop/`. Codes are enforced kebab by `pnpm check:repo`; never hand-build the
  string.
- **SEO**: `src/lib/public-site/structured-data.ts`; `openGraphSite` in `src/lib/public-site/site-metadata.ts` (see the
  surfaces rules for why every page with an `openGraph` block spreads it).
- **Feature areas**: `src/features/<area>/` with a `README.md` stating what the area owns, what
  it does not and its invariants; a concept is `<area>/<concept>.ts` or a folder whose `index.ts`
  is its door, and `@/features/<area>/<concept>` is the only importable form. A deep import, a
  concept folder with no index, an area with no README, or a file loose under `src/features` fails
  `pnpm check:architecture` (ADR 20261121-feature-areas). Integrations
  (`src/features/shop-setup/integrations/`): one registry (`registry.ts`) names each provider and its event types,
  `dispatcher.ts` drains the outbox, one adapter per provider; a Zapier hook URL is pinned to
  `hooks.zapier.com` over https — never an arbitrary host.

## Dependency direction

`app → features → lib/db`, one way, enforced by `pnpm check:architecture`: `src/lib`/`src/db` may
import neither `src/app` nor `src/features`. Routes stay thin; the rules live here. Five seams
inside that direction are enforced too (ratcheted in `scripts/ratchets.json`): `src/lib` takes only
*types* from `src/db` (a loader that reads belongs in `src/db` or a feature module), nothing under
`src/app` imports `drizzle-orm` (a query is a named `src/db` function), `src/lib` takes only
*types* from `drizzle-orm` (its query half is the `src/db` twin), `src/db` takes no translator value
from `@/i18n/messages` or `@/i18n/staff-messages` (it returns codes and data; the files that still
compose a sentence, mostly outbound messages, are banked until the sentence has a home), and
everything outside `src/db` reaches the trips modules through the `@/db/trips/trips` barrel. A general one: a directory
directly under `src/lib` or `src/db` that holds an `index.ts` is a module, and outside it only the
index is importable (issue #2754). Test files and the e2e fixture
routes under `src/app/api/test/` are exempt. Inside `src/db`, a module imports the `trips-*` sibling
it needs rather than the barrel, so the barrel never closes an import cycle. The guard is a hand-written
import reader on purpose: dependency-cruiser found the same violations, but it cannot parse imports
with TypeScript 7 and cannot check the feature README or run the ratchet (ADR
20261012-architecture-guard-stays-hand-written).

## Read time through the clock

`src/lib`, `src/db`, and `src/features` never call `new Date()` / `Date.now()` directly — use
`nowDate()` / `nowMs()` from `src/lib/time/clock.ts` (default a `now` parameter to it). This is what lets
the e2e fleet freeze one instant so the clock-anchored seed and every render stay pixel-stable for
visual regression; in production the clock is the native call, unchanged. Biome's `clock` rule
enforces it. Never stabilise a visual test by masking moving text — freeze the clock at the
Playwright harness boundary.

## Trips late-arrival and departure buffer

Because trips often run late, every check deciding whether a departure has sailed, ended, or is
"in the past" allows a **1-hour buffer** on the scheduled time. Ask it through `hasSailed()` /
`hasReturned()` (`src/lib/trips/trips.ts`), never a second `*_BUFFER_MS` and never the comparison by
hand: stated in prose alone the hour reached fifteen spellings, and `pnpm check:repo` refuses the
sixteenth ([docs/agents/repo-checks.md](../repo-checks.md)).

## Codes, not sentences

`src/lib` and `src/db` return **codes, not sentences**; the UI picks the words (ADR
20260731-domain-layer-copy-leaks, enforced by `pnpm check:domain-strings`). A data module that
*feeds* the UI (marketing claims, switching guides, demo roles) holds **message-bundle keys, never
words** — the key-registry pattern of `src/lib/public-site/marketing.ts` / `src/lib/demo/demo-roles.ts` — and the
registries listed in `scripts/check-domain-strings.mjs`'s `proseFreeFiles` hard-fail on any
unexempted prose literal.

## Every formatter names its zone

The `src/lib/time/format.ts` formatters take `timeZone` as a **required** parameter so a missing zone is
a compile error rather than a wrong time. A value with no instant in it (a date-only calendar date,
a wall-clock time of day) says `timeZone: "UTC"` explicitly — see `src/lib/time/calendar-date.ts`.
Every `Intl` formatter is built through `src/lib/time/intl-cache.ts`, never a bare `new Intl.*` at the
call site (constructing one costs ~12x reusing it; Biome's `intlCache` rule).

A formatted date or time is one unit on the line: every formatter in `format.ts` and
`calendar-date.ts` that prints one joins its parts through `keepUnitsWhole`
(`src/lib/time/date-parts.ts`), so "Jul 21" and "7:05 AM EDT" carry U+00A0 inside them and a line
breaks only where the pattern has more than a space (a comma, a range dash, Spanish "de"). A new
one joins the same way. A test matches them with a *string* query, which normalizes whitespace
(`getByText("Jul 21")`, `toHaveTextContent`), or with a regex that spells `\s` or `\u00A0` \u2014 a
regex is matched against the raw text, so `/Jul 21/` never matches, in `getByText` and `toHaveText`
alike; a string that leaves the page plain says so where it leaves (the SMS transport, a field's
own value in `formatWallTime`).

## Safety and security

Safety-critical logic (manifests, roll call, cert gating, medical flags) gets boring code,
failure-path and adversarial tests, and a `dive-domain-expert` review. Auth/authz, token flows and
anything touching personal or medical data get a `security-reviewer` review before merge.
