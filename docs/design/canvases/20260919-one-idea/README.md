# One idea — the app is the day, the boat, or the sea

- **Status:** Superseded by ADR 20261001-logbook (H-20261001-staff-app-restart, decided 2026-10-01), which replaced the time-based bar with a nav of sections and the diver sheet with the diver's record. It was Live under **H-20260919-physical-thing-diveday-day: I · Tide**, decided 2026-09-19; read the table below for what shipped and what the restart removed.
- **Date:** 2026-09-19
- **ADR:** [20260919-one-idea](../../../architecture/decisions/20260919-one-idea.md)
- **Published:** https://claude.ai/artifact/8oUihSuV75uRbj8DrJ9EpU (round 3 first, with rounds 2 and 1 below it for the record; the superseded canvas's own page stays at its URL)
- **Supersedes:** [Nothing to explain](../20260918-nothing-to-explain/README.md) (2026-09-18, rounds 1–2), whose floor and round-2 surface stand and whose three directions and call (H-20260918-three-directions-inset-b) are withdrawn

The sixteenth design canvas, and the third round of the 2026-09-18 brief. The owner's read of round 2,
the same evening: "You're still not thinking big enough. I think the way that our current design looks
in its entirety, top-down, needs complete rethinking." This canvas takes that at its word. Every
canvas before it — Reef, One hand, Clear the deck, and Nothing to explain's two rounds — kept the
app's skeleton (pages of rows under a nav of nouns) and argued about its clothes. An Apple product is
one idea about the thing itself: Weather is the sky, Wallet is the cards, Maps is the map. So the
cover puts **the entire current app on one sheet** (57 distinct surfaces at phone width), names the
test ("name the physical thing the app is"), and the three boards beside it draw **three whole
products**, each built on one physical thing a dive shop already thinks in — **I · Tide**, the app is
the day; **II · Deck**, the app is the boat; **III · Chart**, the app is the sea — on the same fiction,
the same six screens, each with its own home, its own way to reach anything, its own material and its
own thing to tap. There is one call, H-20260919-physical-thing-diveday-day: which thing. **Nothing here is normative**; the ADR carries
the three ideas as tables, the recommendation and the call, and code obeys the ADR.

## Artboards

One page: the cover on the left, the three ideas in a row beside it, so the same screen can be
compared across the three by scrolling sideways.

| File | What it shows |
| --- | --- |
| `Main.dc.html` | The cover: the read, the entire current app on one sheet with what it leaves out, the count (99 routes, 21 destinations, 18 settings pages, 15 canvases), the ledger of what every canvas kept and changed, the three ideas as cards, the same morning in three pockets side by side, what every idea deletes and what none touches, the recommendation with the one call, how it lands |
| `Tide.dc.html` | **I · Tide** — the sky at the top is the shop's own hour, the boats sit on the hours they leave, the tide breathes under them, a line for now. The home in a pocket at 6:40 AM and the 7:00 departure at 6:58; the home on a desk with the week beside it; the night roll call at 7:26 PM under a dusk sky; the storefront under the noon sky in the shop's own face; what it deletes, keeps and where it is weakest |
| `Deck.dc.html` | **II · Deck** — each hull an object in its own colour with its seats bow to stern; a seat fills when someone books, turns green when they step aboard, red when they cannot; roll call is tapping seats. The stack in a pocket and Mantis II's page; the shelf on a desk with the week as boats; the night roll call on Skiff; the storefront with the seat you are about to take |
| `Chart.dc.html` | **III · Chart** — the shop's own water, north up: the dock, the rings, the reef line, the sites where they are, today's boats on their tracks. The chart with the day as a sheet over it and Mantis II's voyage; the chart on a desk beside the day; the chartplotter at night; the storefront's "where we go" |

`today-everything.jpg` is 57 distinct surfaces of the running app at `b49abbe` on 2026-09-19 —
every route a signed-in owner or a diver could reach on the demo shop, over four capture passes
between the dev server's restarts (#1882) — captured at 390 wide in light, the first screen of each, tiled ten to
a row with the page's title and path under it, and downsampled. It is evidence, dated like the rest
of the canvas, and is never refreshed. `canvas.json` lays the four boards on one page and pins one
note.

## The fiction every board holds to

The same one as every canvas since Clearwater, so these boards compare with last week's. **Blue
Mantis Divers**, Key Largo (EDT), green `#1d7a5f`, Bricolage Grotesque on its storefront, boats
*Mantis II* (12 seats) and *Skiff* (8), Dana Reyes at the desk, Keiko Tanaka and Sal Moretti as
crew. The day is **Thursday, August 27, 2026, at 6:40 AM**: the 7:00 Two-Tank Reef — Molasses &
French on Mantis II, 10 of 12 booked, 6 here (Ravi Nair, Hannah Liu, Ben Carter, Emma Fischer, Ines
Costa, Nadia Petrov), Grace Mensah's Advanced card awaiting a look and Priya Sharma's waiver not
sent so neither can board yet, Nadia without an emergency contact, Hannah, Ben Carter and Emma
without rental sizes, Hugo Marsh and Ben Okafor not here yet; the 1:00 Wreck Trip — Spiegel Grove,
full, no crew assigned, Tomás Ferreira without a card for a deep wreck; the 7:30 Night Dive — City
of Washington on Skiff, 3 of 8, no last-minute deal sent, Jonas Berg's first dive since 2019. At
the desk: three messages waiting, one review waiting (Lars P.), Priya's $95 at 6:02 not yet
confirmed by Stripe, Dana's unfinished booking of Emmet O'Brien on Friday's 7:00. The week: Friday's
7:00 Morning Two-Tank at 9 of 12 and 8:00 Deep Wreck — the Duane at 1 of 8, Saturday's 11:00 sold
out with two waiting and its 7:30 at 5 of 8, Sunday's 11:30 — Benwood at 3 of 12; 62 of 84 seats
sold. The roll call on Mantis II at 6:58: 9 of 10 aboard, Hugo Marsh not aboard. The night roll
call on Skiff at 7:26 PM: 2 of 3 aboard (Amira Khan, Lars Petersen), Jonas Berg not aboard, Keiko
Tanaka as crew. Every name, number and time is demo-seed fiction. Nothing here is real customer
data.

## What every board holds to

- **The same six screens**, so the three ideas compare by eye: the home in a pocket at 6:40 AM; the
  7:00 departure at 6:58 (two minutes to lines off); the home on a desk at 1280; the night roll call
  on Skiff at 7:26 PM; the storefront in a pocket.
- **Round 2's surface** beneath every idea: the device's own face with Inter then Geist as the
  fallback, one DiveDay blue in two strengths on staff surfaces, red and amber always beside a word,
  green only as the aboard fill, two concentric radii, capsules, an iPhone around every pocket frame,
  black at night. The three ideas differ in what the page *is*, not in what it is wearing.
- **The storefront keeps its face**: Harbor's Bricolage Grotesque on the shop's name and the shop's
  own colour on the one filled control, over the idea's own structure.
- **Safety is drawn exactly as it is**: a blocked diver is red beside a word on every board, the roll
  call is one tap per name, the count on the surface is the same picture as boarding.
- **Nothing is invented that the product cannot compute.** The sun, the tides, the seas and the wind
  come from `src/lib/sun-moon.ts`, `departure-tides.ts` and `marine-forecast.ts`; a boat's seats from
  `boats.capacity`; a site's place from `dive_sites.forecast_latitude/longitude`. Each board's foot
  names what each idea would add (one column for Deck, a coastline decision for Chart).

## Known deviations, on purpose left in

- **The chart's coastline is a stylised placeholder.** The land on Chart's boards is a soft shape
  drawn to make the picture read; the product holds no coastline. The ADR ships v1 without one (the
  dock, the rings, the sites) and names the follow-up.
- **The dusk and dawn skies are gradients chosen by eye.** The rule the ADR states is one flat
  gradient per hour computed from the almanac; the exact stops are the implementer's.
- **Deck's hull colours are invented** (a blue for Mantis II, a teal for Skiff). The column that would
  hold them does not exist yet and is named in the ADR.
- **Every fact on the boards is the fiction's**, including the tide turns, the moon and the seas.

## Slices

Six rows have shipped and one is in progress; read the Status column before treating any row as an
instruction. Round 2's surface rows (22a, 22b, 22i on the superseded canvas) landed first, because
every idea is drawn on them. When a slice lands, the component that must not drift names the ADR in
its doc comment, a test pins the rule, and this table moves.

| Slice | Status | Lands in | Pinned by |
| --- | --- | --- | --- |
| 23i — the day itself: `sky-scheme.ts`, `day-strip.ts`, `SkyBand`, `DayStrip` — geometry and gradients, prose-free, gating nothing | dropped | shipped, then removed by ADR 20261001-logbook: the sky band, the sun-arc strip and the almanac behind them are gone | — |
| 23a — the picked idea's home: `/shop/[shopSlug]` becomes the day (I), the stack (II) or the chart (III), on round 2's surface; the Today spine's actions become the idea's own things (hours, seats, tracks) | shipped | `src/app/shop/[shopSlug]/_components/day/DayHeader.tsx` | `e2e/day-spine.spec.ts` "the day stands at the top of its own page" |
| 23b — the shell: the nav of nouns leaves — no tabs, no More, no dock; a date, a search and the shop's name (I), the shop's card (II), the dock (III); `staff-destinations.ts` regrouped into the idea's places; ⌘K stays as the search (replaced by the sections nav of ADR 20261001-logbook) | shipped | `src/lib/platform/staff-destinations.ts` | `src/lib/platform/staff-destinations.test.ts`, `e2e/staff-nav.spec.ts` |
| 23c — the departure: the hour page (I; its strip removed by ADR 20261001-logbook), the hull with its seats (II), the voyage on the chart (III); the four trip tabs one page; the roll call's one tap untouched beneath | shipped | `src/app/shop/[shopSlug]/trips/[id]/page-body.tsx` | `src/lib/hull.test.ts` (the canvas's own outlines, verbatim), `src/app/shop/[shopSlug]/trips/[id]/_components/TripHull.test.tsx`, `e2e/trip-hull.spec.ts`, `e2e/boat-loop.spec.ts` "the departure reaches its manifest, and carries its packing list" |
| 23d — the storefront's front page on the idea, in Harbor's face and the shop's colour: the day and the week (I), the boat you are about to book (II), where we go (III) | shipped | `src/app/s/[shopSlug]/_components/ShopfrontHero.tsx` | `src/app/s/[shopSlug]/_components/ShopfrontHero.test.tsx` (the sky that filled a photo-less band was removed by ADR 20261001-logbook) |
| 23e — the diver, the counter and the walk-in reached through the idea: search and a sheet over the home; the person's record unchanged inside it | dropped | shipped, then removed by ADR 20261001-logbook: a diver the search finds opens their record | `e2e/search.spec.ts` |
| 23f — the week, the requests and the season on the idea: the Board becomes the week; a request is a ghost day (I), a boat to put out (II), a track to add (III) | shipped | `src/app/shop/[shopSlug]/schedule/board/_components/WeekBoard.tsx` | `src/lib/trips/week-seats.test.ts`, `src/lib/crew-and-boats/usual-crew.test.ts`, `src/app/shop/[shopSlug]/schedule/board/_components/ScheduleBuilder.test.tsx`'s "ScheduleBuilder week board" — "says a day with no departures has none, and still offers to fill it", "is the board's one reading, at every width, with no stream beneath it", and the "the week says who is crewing, and only where it differs" block — and the `schedule-builder-asked` capture in `e2e/visual.spec.ts` |
| 23g — the rest, one family per session: courses, gear, money, reviews, staffing, and Settings behind the shop's name | shipped | `src/lib/platform/staff-destinations.ts` | `src/features/day/today/closeout.test.ts`'s `dayTakings`, `src/app/shop/[shopSlug]/settings/settings-doors.test.ts`, `src/lib/platform/staff-destinations.test.ts`'s "lights Today for the gear register", `e2e/day-close.spec.ts`, `e2e/staff-nav.spec.ts`'s "the gear register lights Today" |
| 23h — night and glare on the idea: by the hour (I) or by the device (II, III); glare as the crew's word in the roll call's bar; the black-on-white twin held by a test | dropped | ADR 20261001-logbook removed glare mode; the roll call's one high-contrast surface is Boat mode, with the `prefers-contrast: more` boost | — |

### 23f: the deletion was its own change, and needed two commits in front of it (2026-09-20)

The row shipped with the week drawn as day rows and the vertical day stream still underneath it,
gated at `xl` — so the board still composed the same departures twice, which is the thing the slice
set out to end. That half is done now (#1923), and what held it up is worth keeping:

- **A stream row said things a week row did not.** Crew, hull, dive mode, wind and the full time
  range. Deleting the stream on that footing takes *which boat has no divemaster* off the board —
  the question a manager opens it on a Thursday to answer — and nothing in the suite goes red for
  it. Aaron chose "carry the facts up, then delete" over "let them move to the departure page".
- **Two behaviours were keyed to the composition rather than to the surface**, and would have gone
  down with it silently: the add panel's catalogue fetch (gated on the stream's key prefix, so a
  day's panel would have opened onto selects reading "Loading…" forever) and the dismiss-on-Escape
  listener (keyed to the stream's row menu, so the week's action strip had never had one).
- **The whole functional e2e fleet ran one pixel below the breakpoint on purpose**, so that every
  flow spec drove the stream. That pin is gone and the fleet runs at a plain 1280.

**The wind did not come up**, and is #1936 rather than a silent loss: it is informational only, the
trip page carries it, and whether a board row should print a forecast is a question rather than an
oversight.

### 23a: it was waiting on 23c, and 23c shipped (2026-09-20)

The row stood `in progress` on its own note — "the spine's actions move with 23c" — and 23c is
`shipped`. Read against the built page, both halves hold: `/shop/[shopSlug]` opens with `DayHeader`
over a sky that wears the hour (`data-scheme` of `dawn` / `day` / `dusk` / `night`, and nothing else
decides it), the date is the page's name, and beneath it the spine is `DayStation`s in clock order —
hours, which is the idea's own thing rather than a queue of tasks. `e2e/day-spine.spec.ts`'s "the day
stands at the top of its own page, drawn and then said" holds it. The row's third column is the
day's top alone, the way every other `shipped` row names one file; the spine's stations are
`_components/today/DayStation.tsx` beneath it. Flipped to `shipped` while editing the 23g row
below; nothing in that slice changed it.

### 23g: all six are settled, and two of them needed nothing (2026-09-20)

The row names six families and treats them as one session's work. Reading them one at a time, they
are not the same size, and two needed nothing:

- **staffing** was **already done before Tide** and must not be re-done. `src/features/crew-and-boats/staffing-week/rules.ts`
  and `/shop/[shopSlug]/staffing` read as a week — people as rows, the shop's seven days as columns,
  shifts as chips, a departure needing crew in its own day cell — which is ADR
  20260827-the-shops-shelves decision 3.
- **Settings** is exempt by the ADR's own wording: *"Only Settings has no hour and lives behind the
  shop's name"*, which slice 23b did.
- **courses** had a real gap and it is closed (#1929): the staff roster was a catalog with no time in
  it while the public course page listed sessions. A course now says when it next runs, in the shop's
  own scope.
- **money** had the last unclaimed part of decision I · Tide's sentence — *"money is what the day
  made"* — and it is closed (#1930). The day's takings read above the closing block, gated on
  `canPerson(…, "viewShopReports")`, derived by `getMonthlyReport` over the shop's own day rather than by a
  second query. The placement was a human call: `ClosingBlock`'s charter is "two things and nothing
  else", so a figure inside it would have overturned ADR 20260827-clearwater-surface-language
  decision 4 by implication. Aaron decided a sibling above it, in session, on 2026-09-20.

- **gear** was filed under the wrong time, and the mapping said so itself (#1937). Slice 23b moved it
  from `navGroup: "daily"` to `place: "shop"` — the place with no hour in it, defined by living
  behind the shop's own name — while leaving the row's own comment reading "chasing returns is the
  day's rhythm, **not** configuration". It never lived behind that name either: Settings carries a
  `SettingsDoorRow` for the site library, the waiver template, promo codes, the team and the
  calendar feed, and none for the fleet, so on a morning with nothing overdue the register was
  reachable by the search alone — the finding ADR 20260813-more-is-the-shops-other-door retired an
  earlier nav on. It is `place: "day"` now, beside `divers`, `checkIn`, `walkIn` and `inbox`, which
  are whole lists too and are the day's for the same reason. A wetsuit goes out at eight and is
  chased at four.
- **reviews** needed nothing, and that is the finding rather than an absence of one. `place:
  "season"` is the ADR's own sentence verbatim — "what the days added up to: the money, the month,
  the reviews" — every row names the departure and the date it was dived and links to both the trip
  and the diver, which is the idea's "reached from the object it belongs to", and its pending work
  is a Today row rather than a nav badge.

**The half nothing held.** `place: "shop"` is a claim about *where a surface is reached*, and no
test tied it to the doors that make it true — which is exactly how it came apart on the day it was
written. `settings-doors.test.ts` now asserts that Settings carries a row for every `shop`
destination **and for no other**: the first direction is the gear bug, the second is Settings
growing back into the nav of nouns 23b deleted.

### 23e: two of its three were already done (closed 2026-09-20)

The row names three things reached through the idea — the diver, the counter and the walk-in — and
only the first was work. The counter (`/check-in`) and the walk-in (`/check-in/walk-in/[tripId]`)
are both `place: "day"` rows in `src/lib/platform/staff-destinations.ts`, which is what slice 23b's regroup
into places-in-time already meant by "on the day": they are filed under the hour they happen at and
reached from the search, like every other destination that is a place.

The diver is the exception the ADR's own decision I names: *"a diver with no booking has no hour;
the search finds them, and their record opens as a sheet over the day."* A person cannot be filed
under a time, so the only two honest answers were to spend the day navigating to them or to lay
them over it. That is the whole slice.

What it cost beyond the sheet: `DiverStatusLedger` needed a `recordPath`, because its fix links are
bare `#fragment`s that mean nothing anywhere but the record; `?diver=` needed adding to
`CAPABILITY_QUERY_PARAMS`, because the day fires a server-side `trackEvent` on every render; and the
sheet needed its own `<Suspense>`, because three more reads inside the day's one boundary blanked
the spine this slice exists to keep on screen.

### 23c: what the row meant, and what it cost (closed 2026-09-20)

The row above says "the four trip tabs one page", which was written against a
four-tab world and reads as more work than is left. Verified against the code:

- **There are three tabs, not four.** `TripSubNav` renders Trip · Manifest ·
  Prep. The fourth, Guests, collapsed in slice 5e (ADR
  20260827-the-departure-is-two-working-surfaces) — its roster *is* Trip's
  body. `/guests` survives as a compatibility route whose three db reads are a
  strict subset of Trip's, with identical arguments.
- **"The Conditions tab" is already deleted.** Conditions is a row inside
  About's disclosure with a collapsed summary, not a tab. It holds the
  automated outlook *and* the editor a shop writes conditions in, so it is a
  working surface and stays where it is.
- **"What is due before lines off, then who is aboard" is already built.** It
  is the roster ledger's two groups — "Still to clear", each blocked diver
  with their blocker's sentence, the fix link and a note, then "Ready". Two
  groups in one ledger rather than two headed lists: the artboard's frame, not
  its information. A second section drawn from `collapseDiverActions` was
  built, looked at, and reverted — it said the same thing about one diver a
  third time, and was the poorest of the three tellings.
- **The manifest cannot join the page**, and this is structural rather than a
  preference: `print/_components/TripPacket.tsx` imports `manifest/page` and
  `prep/page` **as components** and renders them for the paper day, so
  deleting either route deletes the printed packet. `?checkpoint=` is a URL
  contract with seven external deep-links, `isLiveManifestPath` hides the
  phone dock on that exact segment, a service worker and an encrypted offline
  store hang off it, and it carries fifteen db reads nothing else shares. The
  artboard keeps it too — "reached through the departure's hour".

**So what was left was one slice: the tab strip goes and Prep folds in.** They
went together — deleting the strip without folding Prep would have left Prep
reachable only by URL. What shipped:

- **The packing list reads under the roster it is derived from.** `PrepBody`
  is one component with two callers: the departure page, which renders it
  inside its own `<Suspense>` because `getTripPrep` is six gear queries and
  nobody above it should wait on the counter, and `/prep`, which the paper day
  composes as a component and which therefore could not be deleted. `?group=`
  moved onto the departure page with it, so the by-item / by-diver switch is
  the same control on both.
- **The manifest is one chip in the sky band**, not a tab and not on the hull —
  a shore dive has a roll call and no boat. Its own eyebrow, and Prep's and
  Guests', now name the departure rather than the board: with no strip moving
  you sideways, the page above these three is the departure they are readings
  of.
- **The gear forms land on the departure.** `assignGearUnitAction` and its
  three siblings redirected to `/prep`; a staffer who hands over a set from the
  departure page would have been dropped on a page with no roster and no way
  back to the one they were working.
- `layout.tsx`'s `instant = false` — the last one in the app — is untouched.
  Nothing moved under it: the departure page kept its own boundary and gained
  one more inside it.

**What the dive-domain review then made it fix** (20260920), because folding a
surface in moves more than the pixels:

- **The manifest chip is not gated on `cancelled`.** It was, beside Add diver —
  and with the strip gone it is the departure's only door to the roll call,
  while `pulseNeeded` is false on a cancellation too. A blow-out cancels the
  *trip* and leaves every booking active, so the call that comes at 06:40 with
  six people already tapped aboard is when a crew needs the roll call most. The
  hull is not the precedent: a hull is a picture of a plan, a roll call is a
  record of people.
- **A cancelled departure packs nothing, and says so.** The tank tiles, the
  nitrox panel, the missing-size and staff-fit panels, the support panel and
  both kit tables all still computed on a blown-out boat, and every one is an
  instruction about a check-in that is not happening. What survives is the half
  a cancellation creates work in — units reserved, sets already out, and the
  two controls that undo them — minus the pickers, because a new reservation
  would hold an exclusion window against the boat that *is* sailing.
- **A bad moment at the gear counter costs the gear counter.** `<Suspense>` is
  not an error boundary, so a throw from any of `getTripPrep`'s six queries
  took the roster, the blockers and the manifest chip with it.
- **The tank total kept its derivation.** "N divers · N diving crew · N dives ·
  one tank per diver per dive" lived in `/prep`'s page header, which the
  departure page does not have — so a captain read a total over a roster half
  its size with nothing saying the number is per *dive* and includes the diving
  crew's own tanks. It is drawn inside `PrepBody` now, where both callers get it.
- **Four inbound links followed the list**: the departure's own prep-gaps pulse
  fact, the day's `dive_prep` and `nitrox_gate` rows, and the rental slip's way
  back. `PREP_SECTION_ID` lives in `src/lib/trips/element-id.ts` because `src/db`
  names it too.


## Working on it

The boards are plain HTML with the shared stylesheet blocks pasted between marker comments
(`/* kit:start */`, `/* app3:start */`, `/* tide:start */`, `/* deck:start */`, `/* chart:start */`,
`/* cover3:start */`); the day strips, the hulls and the charts are SVG generated from a few numbers
(the sunrise, the tide turns, a boat's seats and their states, a site's place) so the hours and the
counts are true. Edit a `.dc.html` directly, or regenerate all four from the same blocks; keep every
board under the 400 KB cap and every image downsampled.
