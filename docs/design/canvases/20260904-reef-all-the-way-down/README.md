# Reef, all the way down — every surface, every open idea, and a wider budget

- **Status:** Shipped (its ADR was Accepted on 2026-09-04 with H-20260904-reef-go-all-way Chosen; every slice below has landed, 16a through 16j)
- **Date:** 2026-09-04
- **ADR:** [20260904-reef-all-the-way-down](../../../architecture/decisions/20260904-reef-all-the-way-down.md)
- **Published:** https://claude.ai/code/artifact/7b7af489-4f19-47cc-b202-26383b362561

The ninth design canvas. The owner's brief on 2026-09-04: the feature ideas in GitHub Issues have
never been selected against; the frontend does not reach the quality the designs depict; consider
everything top-down, nothing sacred; and the product is too restrained — there are delight angles
it is missing. Every surface was captured from the running app on the day (the `Gap` board carries
the pixels), all thirty-six open feature issues were read (the `Verdicts` board gives each one
line), and the direction picked on 2026-09-01 — Reef in Geist, Harbor for the diver — is taken to
the bottom of the eight surfaces a shop and a diver live in. **Nothing here is normative**; the ADR
carries the decisions, three of them are the owner's, and code obeys the ADR.

## Artboards

Two pages. The first argues; the second shows.

| File | What it shows |
| --- | --- |
| `Main.dc.html` | The cover: the three findings, the five moves in the order they land, the owner's three calls, how to read the canvas, what it leaves alone, the hand's eighth drawing |
| `Verdicts.dc.html` | Every open feature issue — the thirty delight tickets under #1160 and six more — with a verdict (drawn, adopt, fold, hold, decline), where it lands, and why |
| `Budget.dc.html` | The delight budget widened along one axis, time: eight rules, each naming what renders when it is not true, and every ban restated |
| `Gap.dc.html` | The shipped home, booking page, storefront and manifest beside what Reef drew, with the numbers, and why the slices missed the pictures |
| `Home.dc.html` | The shop home at 1440, 6:40 AM: the band at dawn, the fact of scale, the station as a panel, the stage chip, the intent count, the no-show and welcome rows |
| `Evening.dc.html` | The same page at 6:10 PM: two settled boats counted in souls, the open-seats debrief, the plan-change line, the leftovers with the rental-fit question |
| `HomePhone.dc.html` | The morning at 390, with the dock |
| `Storefront.dc.html` | `/s/blue-mantis` at 1440 in the shop's brand: the live line, "next with space", the lens rail, a lens word on every row |
| `BookingPhone.dc.html` | The public booking page at 390, bounded: three tiles and a door, two alternates with reasons, the intent question, the rusty diver's three offers, the form |
| `ThreadPhone.dc.html` | `/ready` at 390: "Anything changed?" over the facts the shop kept, provenance on the arrival card, and the line the link shows when the boat is back |
| `AfterPhone.dc.html` | `/recap` at 390: the postcard with its number, the private line, save-as-image, the private pulse under the review, the next dive with its reason |
| `ManifestPhone.dc.html` | The manifest at 390: the catch-up strip, the stage strip, the welcome word under a name, the plan-change door — and no drawing, coral or motion |

`ShippedHome.jpg` and `ShippedBooking.jpg` are the two captures the `Gap` board reads, taken from
`pnpm dev` on 2026-09-04 with `scripts/screenshot.mjs` (the demo shop, light, 1280 and 390). They are
evidence, dated like the rest of the canvas, and are never refreshed. `canvas.json` lays the boards
out on two pages and pins four notes.

## The fiction every board holds to

The same one as every canvas since Clearwater. **Blue Mantis Divers**, Key Largo (100 Ocean Drive ·
+1 305 555 0142 · hello@demo.invalid), ★4.3 across 83 reviews, boats *Mantis II* and *Skiff*,
default crew Keiko Tanaka and Sal Moretti; Dana Reyes owns the desk. The day is **Thursday,
August 27, 2026**, and the three boats are the ones the Reef canvas drew: the 7:00 Two-Tank Reef,
the 1:00 Wreck Trip, the 7:30 Night Dive. The morning boards are at 6:40 AM while the first boat
boards; the evening board is at 6:10 PM with two boats home. Every diver's name is invented, and
four names the Reef canvas did not carry (Ben Okafor, Ada Lindqvist, Hugo Marsh, Lina Costa) exist
only to give the welcome cue, the no-show row and the rental-fit question someone to be about.

The diver's boards are the demo shop's brand as seeded: green `#158462` (derived to `#13795a` as a
fill), Bricolage Grotesque for headings, the three badges it carries.

## What every board keeps

Reef's tokens, radii, type ladder and bed (13a); the three shipped moments; Geist as the only face
on a staff surface; the safety floor (44px targets, 16px critical text, AA, never colour alone);
the coral count of three; and the whole illustration rule — the `ManifestPhone` board has no line of
the hand on it, which is the point of drawing it.

## Known deviations, on purpose left in

- The stage chip's fifth word, **Home**, takes the roll call's success tone; every other stage is
  lagoon. That is a deliberate exception to "a wash is not a status" and the Budget board says so.
- The fact of scale on the `Home` board sits above a danger-toned "First thing" panel. The ADR
  decides that a fact is not a compliment and may sit beside a blocker; if the owner disagrees the
  fact renders nothing on a morning with a blocking door, and the board is not redrawn.
- The `Storefront` board's hero is a gradient labelled as the shop's photograph; the canvas carries
  no photograph because the app's are the shop's own.

## Slices

By surface, because the Gap board's last finding is that sequencing by token and by moment is how
the pictures were missed. Each row ends with the standing obligation: the component that must not
drift names this ADR in its doc comment, and a test pins the rule.

| Slice | Status | Lands in | Pinned by |
| --- | --- | --- | --- |
| 16a — the station is a panel: `DayStation` on a `SectionCard`, the tile leading, one line per row, the log door a quiet link (the incident-export amendment keeps it on every departure), the dial at 76 | shipped | `src/app/shop/[shopSlug]/_components/today/DayStation.tsx` | `src/app/shop/[shopSlug]/_components/today/DaySpine.stations.test.tsx` |
| 16b — the band follows the clock (Budget 1) and the fact of scale (Budget 3): season start setting, the count, the line (`factOfScaleFor` in `src/features/day/today/today.ts`) | dropped | the band and its hour wash were removed by ADR 20261001-logbook; the fact of scale stays, in `factOfScaleFor` (`src/features/day/today/today.ts`) | — |
| 16c — the boat says where it is (D20, Budget 4): `trip_stage_events`, the manifest's stage strip, the home's chip, the storefront's live panel, the thread's line; the boat drawing (Budget 2) | shipped | `src/lib/trips/trip-stages.ts` | `src/lib/trips/trip-stages.test.ts`, `src/features/trips/trip-stages.test.ts`, `scripts/check-stylesheet.mjs` (`boat-motion`), `e2e/boat-stage.spec.ts` |
| 16d — the manifest's top: the catch-up strip (D42 with D27 folded in), the plan-change door (D24), the welcome word (D22) | shipped | `src/app/shop/[shopSlug]/trips/[id]/manifest/_components/CatchUpStrip.tsx` | `src/app/shop/[shopSlug]/trips/[id]/manifest/_components/CatchUpStrip.test.tsx`, `src/lib/desk-events.test.ts`, `src/lib/day/welcome-cue.test.ts`, `src/db/desk-events.test.ts`, `src/app/shop/[shopSlug]/trips/[id]/manifest/_components/DiverRowTrigger.test.tsx` |
| 16e — the booking page bounded: three field-guide tiles and one door, the other departures worth a look (D01), the intent question (D12 with D23's count folded in), the rusty diver's offers (D18); the composition test that holds the length | shipped | `src/app/s/[shopSlug]/trips/[id]/_components/TripPitch.tsx` | `src/app/s/[shopSlug]/trips/[id]/_components/TripPitch.test.tsx`, `src/app/s/[shopSlug]/trips/[id]/page.render.test.ts`, `src/features/bookings/worth-a-look.test.ts`, `src/lib/trips/dive-intent.test.ts`, `src/lib/training/re-entry.test.ts` |
| 16f — the storefront's lenses (D02) and "next with space" | shipped | `src/app/s/[shopSlug]/_components/UpcomingDepartures.tsx` | `src/app/s/[shopSlug]/page.render.test.ts`, `src/lib/trips/trip-lenses.test.ts`, `src/features/trips/trip-lenses.test.ts`, `e2e/schedule-lenses.spec.ts` |
| 16g — the thread: "Anything changed?" (D15 with D19 folded in), provenance chips (D51, Budget 5), the rental-fit line (D14) | shipped | `src/app/(token)/ready/[token]/_components/ChangedFacts.tsx` | `src/lib/boarding/thread-steps.test.ts`, `src/app/(token)/ready/[token]/page.render.test.ts`, `src/app/(token)/ready/[token]/_components/ChangedFacts.test.tsx`, `src/components/TripChangeLedger.test.tsx` (the provenance chips came off in the 2026-10-24 visual review, B21) |
| 16h — the evening: souls not seats (#1346), the open-seats debrief (D47), the rental-fit leftover (D14), the plan-change meta (D24) | shipped | `src/app/shop/[shopSlug]/_components/today/ClosingStation.tsx` | `src/features/day/today/closeout.test.ts`, `src/features/bookings/open-seats/rules.test.ts`, `src/lib/boarding/manifests.test.ts`, `src/features/day/today/closeout-reader.test.ts`, `src/app/shop/[shopSlug]/_components/today/DaySpine.test.tsx`, `e2e/day-close.spec.ts` |
| 16i — the recap: the postcard's number, save-as-image (#1081), the private line (D33), the private pulse (D40), the next dive (D35) | shipped | `src/app/(token)/ready/[token]/_components/AfterState.tsx` | `src/lib/after-the-dive/postcard-image.test.ts`, `src/lib/people/next-dive.test.ts`, `src/features/people/next-dive.test.ts`, `src/features/after-the-dive/recap/recap-pulses.store.test.ts`, `src/app/(token)/ready/[token]/_components/SavePostcard.test.tsx`, `src/app/(token)/ready/[token]/_components/AfterState.test.tsx`, `e2e/recap.spec.ts` |

One of 16i's drawn claims ships as a **stated gap** rather than as an invented fact, and the artboard
is the thing that is out of date, not the code:

- **D35's reason names a person** — "Keiko said the wreck". `trips.recap_shoutout` is trip-level free
  text with **no author column**, and the surface that already renders it says only "From your crew".
  An attribution would have to be guessed, so the shipped reason is `crew_named_site` → "Your crew
  mentioned {site}." Naming the crew member needs an author on the shoutout first.

**D35's "same tags as D02" is closed** (issue #1408). `RecapPageData` now carries the sailed
departure's `lens_id`, so `same_lens` is the fifth reason code — "Another {lens} day." — sitting
below `course_next_session` and above `same_site`. It is a literal id match and one more branch in
`reasonFor`, never a second ranker, and the lens's word is read once per recap rather than per
candidate.

One further deviation from the plan: the course reason ships as `course_next_session` ("The next
session of {course}.") rather than `course_next_step` ("The next step after {course}."). Nothing in
`courses` records what a course *awards*, so "after" would have to be inferred from a
`minimum_certification_level` ladder a shop's catalog is not obliged to be; `trips.course_id`
matching is checkable, and it is the more useful sentence for the student it is for.
| 16j — the ten adopted-unseen issues, built from their own bodies (D05 on H-20260904-reef-go-all-way b, D17, D25, #1363, #1366, D36+D45, D44, D52, #1357) | shipped | `src/db/shop-setup/shops.ts` | `src/lib/trips/trip-revision.test.ts`, `src/lib/messages/reminders.test.ts`, `src/features/sites/dive-site-memory.test.ts`, `src/features/training/course-next-step.test.ts`, `src/db/gear/gear.test.ts`, `src/db/trips/crew-public-consent.test.ts`, `src/db/waivers/waivers.test.ts` |

16f ships with two deliberate deviations from `Storefront.dc.html`. The board draws a dashed **Has
space** pill at the right end of the lens rail, folding the shipped checkbox into it; that filter
already has a control in the filter row, and moving it is a recomposition neither the ADR nor
issue #1162 asks for. And the drawn Friday 8:00 row wears two words ("Easygoing reef · first time
back in a while"); a departure carries **one** lens, because the rail is single-select, "a kind of
day" is singular, and the one meta line has room for one more fragment rather than two. The
singular is the owner's call of 2026-09-10 (issue #1393) and not a first cut: the drawn row's
second word stays undrawable on purpose, so a session reading this canvas against the shipped
storefront should leave it rather than file the missing word as a bug. What made the call cheap is
that it is reversible in the direction that might be wanted. Many later costs one migration (a
`trip_lens_tags` join table) and no redesign — `upcomingTripScope`'s lens predicate becomes an
`exists` instead of an `eq`, the `?lens=<slug>` grammar is identical, and the rail stays
single-select. Many now could not be narrowed afterwards without deciding which of a departure's
words to throw away.

16a and 16b are the first two because the home is the surface the gap was measured on; 16c is
third because every later surface reads the stage. 16j was planned as a bundle in name only, one
pull request per issue; it shipped as two, batch A carrying the .ics sequence and the reminder
rhythm and batch B the six the shop's own words run through. #1284's stored named set of embed
departures is in neither: the owner deferred it on 2026-09-03. #1357 ships its consent stamp and
keeps its take-down question open, which is `ready-for-human` and not an agent's to answer.

## Working on it

The sources here are the working files. To change a board, edit its `.dc.html`, re-seed a fresh
copy with the design skill's helper (every artboard on both pages, `canvas.json`, the two `.jpg`
files, the title "Reef, all the way down"), check it, and republish to the URL above. The seeded
output is build output and is never committed ([design-artifacts.md](../../design-artifacts.md)).
