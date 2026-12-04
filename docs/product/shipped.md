# Shipped

What DiveDay has already built, as a scannable index. This is the "what exists" map; the *why* and
the exact mechanism live in the linked ADRs and the code. Open work — what is **not** yet built —
lives in [features/roadmap.md](features/roadmap.md), which this file keeps uncluttered.

One line per shipped slice, newest first, with a link to its ADR or doc: move an item here when
its slice ships, and delete it when the feature is removed. If code and this list disagree, one of
them is wrong — fix it. `pnpm check:docs` refuses a backticked code path that is not in the tree.

- **A shop is free, with no trial, and every price line follows the configuration** (built
  2026-11-24): The 14-day trial is gone: no trial timer, no "Free trial, N days left" or "Trial
  ended" on Settings > Billing, and `/onboard`'s button reads "Create your shop".
  ([ADR](../architecture/decisions/20261124-free-shops-no-trial.md))
- **The courses page answers a course-led shop** (built 2026-11-16): `/product/courses` now lists
  what a training-heavy shop asked about and DiveDay already does: pool, shore and boat sessions and
  multi-day courses, learning materials and the eLearning fee, referral students and their papers,
  each student's next step, Certify …
- **Lapsed regulars on the divers roster** (built 2026-11-16): The staff divers roster has a "Lapsed
  regulars" view: three or more dive days with the shop, imported prior visits merged and counted in
  the shop's zone, and none in the last twelve months.
- **The count on deck beside the roll call** (built 2026-11-16): In the manifest's details, a crew
  member types the heads they counted on deck at the open checkpoint, crew included
  (`roll_call_deck_counts`, append-only, newest wins).
  ([ADR](../architecture/decisions/20260804-crew-roll-call-is-per-person.md))
- **A drafted emergency text from the manifest** (built 2026-11-16): Under an emergency contact in
  the manifest's person sheet, diver or crew, "Draft a text" opens the phone's message app with a
  draft naming the shop, the person, the departure, its date and its captain (the rostered captain,
  or no captain line without one).
  ([ADR](../architecture/decisions/20260827-the-departure-is-two-working-surfaces.md))
- **A quiet day names the week after's blocked boats** (built 2026-11-16): On a quiet day
  (`spineIsQuiet`), Today lists at most two departures of the week past the queue's one-week horizon
  that already have a blocked diver, soonest first, each linking to its guests
  (`src/features/day/today/quiet-day-suggestions.ts`).
- **Expiring group holds and organizer ledger** (built 2026-11-10): A public organizer can choose
  **Hold seats while everyone pays** when booking a priced party at a Stripe-connected shop.
- **Native departure passes** (built dark 2026-11-10): Apple and Google Wallet departure snapshots,
  signed downloads, PassKit updates, ten-minute delivery, cancellation and erasure under
  20261110-native-wallet-passes. ([ADR](../architecture/decisions/20261110-native-wallet-passes.md))
- <a id="text-contrast-measured-on-the-current-palette-built-2026-11-10"></a> **Text contrast measured on the current palette** (built 2026-11-10): Current light/dark text
  colors are remeasured in #4211. ([measurement record](../design/text-contrast.md))
- **A shared inbox is two divers** (built 2026-11-06): A booking or seat claim on a known email
  under a different name gets a record of its own, holding no email (its seat keeps the typed
  address and is mailed there), and is never held for the desk; only the counter's name prompt holds
  a seat now … ([ADR](../architecture/decisions/20260723-person-email-uniqueness.md))
- **Embeds are paths** (built 2026-11-03): A shop's framed calendar is `/s/<slug>/embed/calendar`
  and a framed departure is `/s/<slug>/embed/trip/<id>`; `?embed=1` is gone and the storefront is
  never framable. ([ADR](../architecture/decisions/20260726-schedule-embed.md))
- **A booking's money is its entries** (built 2026-11-03): `booking_payments` is now a view over
  `booking_payment_events`: a booking's payment state is its newest entry, and `setBookingPayment`
  only appends. ([ADR](../architecture/decisions/20260803-booking-payment-events.md))
- **Erasure removes a person's own data only** (built 2026-11-01): Erasing a diver no longer
  searches other people's free text for their name: departure titles and change values, other crew's
  roll-call and checklist notes, moderation notes on others' reviews, internal notes filed under
  another diver and incident narratives …
  ([ADR](../architecture/decisions/20260802-diver-data-erasure.md))
- **Medical alert for the crew** (built 2026-10-23): A diver writes, after the medical
  questionnaire, what the crew should know in an emergency (an allergy and where the medicine is,
  diabetes, an inhaler); it is sealed with the signature and never gates.
  ([ADR](../architecture/decisions/20260729-staffing-waiver-audit-and-localized-copy.md))
- **Medical alert: print the words, and an emergency read** (built 2026-10-24): An owner or manager
  prints a departure's packet with each diver's medical alert under their row ("Print with medical
  alerts"), so a crew whose phone is dead can still act; each printed diver's trail records it.
- **Shop questions on the release** (built 2026-10-23): A shop adds up to fifteen of its own
  questions to its release on the waivers page (yes or no, short text, whole number, date, or one of
  a list), each optional unless marked "Must be answered to sign"; the editor says what DiveDay
  already asks and warns …
  ([ADR](../architecture/decisions/20260729-staffing-waiver-audit-and-localized-copy.md))
- <a id="ux-audit-continuity-and-operational-trust-merged-2026-10-21"></a> **UX audit continuity and operational trust** (merged 2026-10-21): Search distinguishes failed
  lookup from no matches and prevents activation of a previous query's results; staff form drafts
  survive immediate navigation (#2855/#2856/#2857, PR boat-swap/history handling and buddy cautions
  (#2742/#2727/#2807) merged in [PR is … ([dated UX
  audit](archive/assessments/ux-delight-20261021/report.md))
- <a id="boat-papers-and-safety-kit-delivered-2026-10-09"></a> **Boat papers and safety kit** (delivered 2026-10-09): Roadmap N-08 and the paper half of N-10.
- **Course forms** (delivered 2026-10-08): A shop writes its course forms on the waivers page,
  beside the release. ([ADR](../architecture/decisions/20261008-course-forms.md))
- **Counter rentals** (delivered 2026-10-08): Staff lend tagged units to somebody who is not on a
  boat: **Rent out** on the gear register (also "Rent gear" on a diver record, and ⌘K) opens
  `/shop/[slug]/gear/rentals/new`, which finds or adds the person, takes a window (today at the
  earliest, 31 days at … ([ADR](../architecture/decisions/20260815-minimal-gear-register.md))
- **The Monday email** (delivered 2026-10-07): Every Monday morning in the shop's own zone, the
  owner gets one email about the shop's week: last week's bookings and seats filled against
  capacity, this week's departures and seat fill, divers on this week's boats still owing a waiver,
  reviews received and …
- <a id="a-shop-can-pay-diveday-delivered-2026-10-07"></a> **A shop can pay DiveDay** (delivered 2026-10-07): Settings > Billing
  (`/shop/[slug]/settings/billing`, owner only) shows the plan, the shop's billing standing
  (trialing, free term, active, past due, canceled, trial ended) and the next charge or end date.
  ([ADR](../architecture/decisions/20261007-subscription-billing.md))
- **A set-up request form, and the founder's numbers** (delivered 2026-10-07): Every public "Get set
  up" door, which used to be a mail to `onboarding@dive.day`, now opens `/get-set-up?from=<tag>`.
  ([ADR](../architecture/decisions/20261007-setup-request-form.md))
- **Merging duplicate divers, and checking a card with its agency** (delivered 2026-10-07): A diver
  record's likely duplicates (same mailbox, same phone, or same name and birth date; a name alone is
  never offered) each open a side-by-side merge preview at `divers/[personId]/merge/[survivorId]`:
  both records, the fields they disagree on as choices …
  ([ADR](../architecture/decisions/20260721-manual-certification.md))
- <a id="participants-who-are-not-divers-delivered-2026-10-07"></a> **Participants who are not divers** (delivered 2026-10-07): A booking now has a **participant
  type**: diver, snorkeler or rider (`bookings.participant_type`, codes and every rule in
  `src/lib/participant-types.ts`). ([ADR](../architecture/decisions/20261007-participant-types.md))
- **A page for every feature** (delivered 2026-10-05): Twelve feature pages under
  `/product/<feature>` (online booking, the shop's website, waivers and medical forms, certification
  checks, messages, check-in, the boat manifest and roll call, dive sites, rental gear, the schedule
  and crew, courses, payments), from …
- <a id="no-show-frees-the-seat-delivered-2026-09-11"></a> **No-show frees the seat** (delivered 2026-09-11): Item 11 of the 2026-08-27 sweep (issue #1209).
  ([ADR](../architecture/decisions/20260911-the-confirm-tap-is-the-release.md))
- **Fifteen personas walk the product every Monday** (delivered 2026-09-07): N-61 from the
  2026-09-07 improvement-ideas sheet (issue #1494).
  ([ADR](../architecture/decisions/20260907-persona-bots-file-under-a-ceiling.md))
- **The shop inbox, and answering from the record** (delivered 2026-09-07): N-20's third and last
  slice (issue #1429; the tables and the inbound paths are ADR 20260907-two-way-inbox and pull
  requests #1435 / #1451).
- **The counter survives a lost signal** (delivered 2026-09-07): N-53 from the 2026-09-07
  improvement-ideas sheet (issue #1496).
  ([ADR](../architecture/decisions/20260907-the-counter-survives-offline.md))
- **Something watches from outside, and anyone can ask** (delivered 2026-09-07): N-55 from the
  2026-09-07 improvement-ideas decision sheet (issue #1466), closing
  H-20260724-vercel-selected-web-hosting's last open item and the first row of
  H-20260907-far-diveday-migrate-onto's sequence.
  ([ADR](../architecture/decisions/20260907-external-uptime-monitor.md))
- **The day's profile, before booking** (delivered 2026-09-07): N-06 from the 2026-09-07
  improvement-ideas decision sheet (issue #1479).
- **A minor's release is signed twice** (delivered 2026-09-07): N-38 from the 2026-09-07
  improvement-ideas sheet, which reopened H-20260730-minimum-age-gate-data's own open question:
  until it landed, a twelve-year-old could open the ordinary `/waivers/[token]` link, execute a
  liability release alone, and have every staff …
  ([ADR](../architecture/decisions/20260907-guardian-co-signature.md))
- **The tide window** (delivered 2026-09-07): N-01 of the improvement-ideas sheet, owner decision
  2026-09-07. ([ADR](../architecture/decisions/20261001-logbook.md))
- **Earliest flight, on the recap** (delivered 2026-09-07): N-04 from the 2026-09-07
  improvement-ideas decision sheet (issue #1425).
- **The agent-ready storefront** (delivered 2026-09-07): Owner decision 2026-09-07
  (improvement-ideas decision sheet, N-50; issue #1427). ([marketing.md](marketing.md))
- **A machine rehearses the day every night** (delivered 2026-09-07): N-60 (owner decision
  2026-09-07, improvement-ideas decision sheet): `pnpm simulate:day` mints a fresh shop, sets its
  clock to six in the morning and drives one whole dive day against the production build — a diver
  books on the public page, signs the waiver …
  ([docs/engineering/testing.md](../engineering/testing.md#the-one-day-simulation))
- <a id="before-you-ask-diveday-fills-in-what-it-already-knows-delivered-2026-09-06"></a> **Before you ask: DiveDay fills in what it already knows** (delivered 2026-09-06): The 2026-09-06
  loop, argued on its canvas and decided in ADR 20260906-before-you-ask with every recommended
  option chosen (H-20260906-diveday-fill-already-knows): one rule, drawn six times and shipped six
  times the same day. ([ADR](../architecture/decisions/20260906-before-you-ask.md))
- **Reef for the shop, Harbor for the diver** (delivered 2026-09-01 to 2026-09-02): The
  whole-product direction the owner picked on 2026-09-01 (H-20260901-canvas-direction-brand), argued
  in ADR 20260901-diveday-reimagined and drawn on its canvas, landed as ten slices.
  ([ADR](../architecture/decisions/20260901-diveday-reimagined.md))
- **The product page's "whole list" is the whole list** (delivered 2026-09-01): `/product`'s
  reference index (`productCapabilityIndex`, `marketing.capabilities.*`) grew from 49 chosen lines
  in seven groups to 94 in eight — every shipped workflow in this file, consolidated once under the
  job it does. ([marketing.md](marketing.md))
- <a id="the-trip-surface-folds-overview-into-its-about-panel-delivered-2026-08-29"></a> **The Trip surface folds Overview into its About panel** (delivered 2026-08-29): Slice 5e of
  20260827-the-departure-is-two-working-surfaces puts the departure's three questions in one loop:
  **Trip** says what the departure is and who is coming, **Manifest** says who is aboard, and
  **Prep** says what is loaded.
  ([ADR](../architecture/decisions/20260827-the-departure-is-two-working-surfaces.md))
- **The person sheet and buried emergency reference** (delivered 2026-08-29): A roll-call row now
  opens one person sheet with the diver or crew member's contact reference, readiness facts, buddy
  context, today's trail, and the one deliberate exception act; it carries no call or `tel:` button.
  ([ADR](../architecture/decisions/20260827-the-departure-is-two-working-surfaces.md))
- **Staff status marks are drawn, not typed** (delivered 2026-08-29): Slice 5f replaces status emoji
  with the shared `StatusMark` SVG primitive across live and offline manifests, prep, Today, forms,
  badges, notices, and trip surfaces.
- **Reviews is a worklist** (delivered 2026-08-28): `/shop/[shopSlug]/reviews` is now three ledger
  groups in the order the work runs — **"Waiting on you — N"** with its clear-the-lot act, then
  **"Published — N"** and **"Hidden — N"** quiet beneath it.
  ([ADR](../architecture/decisions/20260827-people-not-lists.md))
- **The first morning is a state of the day spine** (delivered 2026-08-28): Slice 10d of
  20260827-first-light, decision 6, and the last of that record's day-zero half.
  ([ADR](../architecture/decisions/20260827-first-light.md))
- **The day closes where it was worked** (delivered 2026-08-28): Slice 6d of
  20260827-clearwater-surface-language, decision 4, and the delivery of
  **H-20260827-close-out-remain-own**.
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **Orders is a day ledger** (delivered 2026-08-28): The index was a twenty-row table that said the
  same two things down every row: eight of Wednesday's orders each printed "Wed, Aug 26" in a column
  as wide as the diver's name, and the seven seats sold off one reef trip printed its title seven
  times. ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **After the dive, it is still the same link** (delivered 2026-08-28): Slice 7d of the diver's
  thread, ADR 20260827-the-divers-thread, decision 4 — the half of the concept-model row that had
  stayed open since ADR 20260820 ("folding recap into the same link as a post-trip state").
  ([ADR](../architecture/decisions/20260827-the-divers-thread.md))
- **The waiver paces itself** (delivered 2026-08-28): Slice 7e of the diver's thread, decision 5.
  ([ADR](../architecture/decisions/20260827-the-divers-thread.md))
- **The roster is one ledger** (delivered 2026-08-28): `/shop/[shopSlug]/divers` rendered every
  diver **twice** — a stacked card list under `sm` and a three-column table above it — so every
  assertion about the roster had to say which copy it meant, and a name a staffer was scanning for
  competed with an avatar, a … ([ADR](../architecture/decisions/20260827-people-not-lists.md))
- **The waiver is one decision, then one act** (delivered 2026-08-28): The release a shop publishes
  and the signatures standing against it were two tabs that could disagree; they are one page now.
  ([ADR](../architecture/decisions/20260827-people-not-lists.md))
- **The day owns the count, and a fallback says which day it asked for** (delivered 2026-08-28):
  Slice 8f of 20260827-people-not-lists, decision 5, and the last of that canvas.
  ([ADR](../architecture/decisions/20260827-people-not-lists.md))
- **The dive-site library becomes one shelf** (delivered 2026-08-28): Slice 9a of
  20260827-the-shops-shelves, the library pattern.
  ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **The dive-site briefing gets a rail** (delivered 2026-08-28): The rail was retired on 2026-10-24
  under visual review A11. ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **The gear register says one thing once** (delivered 2026-08-28): Slice 9d of
  20260827-the-shops-shelves, the instrument pattern.
  ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **The course editor stops being a wall of boxes** (delivered 2026-08-28): The rail was retired on
  2026-10-24 under visual review A11.
  ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **Staffing is a week, and the gap sits in its day** (delivered 2026-08-28): Staffing was two
  identical card grids and two add forms in one 547-line file: a From/Through window that answered
  "who is working" and never "when", three derived capability pills on every person beside their raw
  enum roles, and the page's one operational …
  ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **Reports is five figures and a ledger** (delivered 2026-08-28): Reports was already the closest
  of the shelves to right — figures, then a table — and it simply wore the old furniture: six
  bordered stat tiles in a three-column grid, none of which floated above anything, for six numbers
  whose whole job is to be read in one …
  ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **The last three shelves stop inventing furniture** (delivered 2026-08-28): Slice 9g of ADR
  20260827-the-shops-shelves, the mapping table's own row: the three surfaces with no board of their
  own — the course roster, the promo codes, and the global Add-booking door — onto the patterns the
  boards argued, with no behaviour to change on …
  ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **The door's mark is drawn** (delivered 2026-08-28): Slice 10a of 20260827-first-light, decisions
  1 to 3. ([ADR](../architecture/decisions/20260827-first-light.md))
- **A dead claim link names the shop it came from** (delivered 2026-08-28): Slice 10c of
  20260827-first-light, decisions 3 and 4.
  ([ADR](../architecture/decisions/20260827-first-light.md))
- **/about spends the impulse it creates** (delivered 2026-08-28): Slice 12f of
  marketing-review-20260827.md, against that review's third finding — help arrives after the
  homework. ([marketing-review-20260827.md](archive/marketing-review-20260827.md))
- **Help arrives before the homework on a switching guide** (delivered 2026-08-28): Slice 12e of
  marketing-review-20260827.md, against that review's third finding.
  ([marketing-review-20260827.md](archive/marketing-review-20260827.md))
- **The product page's dare gets a door** (delivered 2026-08-28): Slice 12d of
  marketing-review-20260827.md, against that review's first finding — the persuasion gradient is
  inverted. ([marketing-review-20260827.md](archive/marketing-review-20260827.md))
- **The day on the homepage gets its evening** (delivered 2026-08-28): Slice 12b of
  marketing-review-20260827.md, against that review's fourth finding: the product's argument is
  delight-first — the shop gets remembered — and the homepage's day ended at 8 a.m.
  ([marketing-review-20260827.md](archive/marketing-review-20260827.md))
- **The homepage says the morning** (delivered 2026-08-28): Slice 12a of
  marketing-review-20260827.md, the first of that review's six to land, against its first two
  diagnoses: the persuasion gradient is inverted, and the terms never stand at the doors.
  ([marketing-review-20260827.md](archive/marketing-review-20260827.md))
- **Onboard is the shop's first form** (delivered 2026-08-28): `/onboard` stops speaking a
  pre-Clearwater grammar: its two `text-lg` h2s over `border-b` hairlines become the program's one
  **group label** spelling ("Your shop" / "You" — the element stays an `<h2>`, so the outline a
  screen reader walks is unchanged), and …
  ([ADR](../architecture/decisions/20260827-first-light.md))
- **The diver record answers one question** (delivered 2026-08-28): Slice 8b of
  20260827-people-not-lists, decision 1, closing issue #780's "unanswered" record.
  ([ADR](../architecture/decisions/20260827-people-not-lists.md))
- **The storefront leads with the shop** (delivered 2026-08-28): `/s/[shopSlug]` opens on **the
  shop**, not on the word "Schedule": the name at display scale as the page's `h1`, the shop's own
  tagline, the review aggregate — drawn stars in the accent, the figure and the count.
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **The counter becomes a boarding instrument** (delivered 2026-08-28): `/shop/[shopSlug]/check-in`
  **counts before it lists**: one departure is in focus, its head count leads as a figure over a 5px
  meter, and the day's other boats are a strip of segmented chips above it.
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **Settings is a rail and a pane** (delivered 2026-08-28): From `lg` up,
  `/shop/[shopSlug]/settings/**` opens as a two-column frame: the whole map of the shop's switches
  on the left, the destination on the right.
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **Team's roles are edited a row at a time** (delivered 2026-08-28): The team page's page-level
  "Save changes" — one button batching every teammate's role checkboxes into a single all-or-nothing
  write, so one row left blank refused every other row's edit — is gone.
  ([ADR](../architecture/decisions/20260827-the-shops-shelves.md))
- **The shared person-row vocabulary** (delivered 2026-08-28): Slice 8a of
  20260827-people-not-lists, decision 6: the three rows every staff surface about people repeats now
  have one spelling each, in `src/components/person/rows.tsx` — `CertificationCardRow`,
  `WaiverStateRow` and `BookingStoryRow`.
  ([ADR](../architecture/decisions/20260827-people-not-lists.md))
- **The schedule board is a week** (delivered 2026-08-28): Slice 6e of
  20260827-clearwater-surface-language (decision 5, width floor
  H-20260827-clearwater-week-board-roadmap).
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **The thread page is a step spine** (delivered 2026-08-28): Slice 7c of 20260827-the-divers-thread
  (decisions 3 and 6). ([ADR](../architecture/decisions/20260827-the-divers-thread.md))
- **The trip page sells, then closes** (delivered 2026-08-28): `/s/[shopSlug]/trips/[id]` reads in
  one order now — hero (the price said **once**, at figure scale, with the calendar and share links
  inside it as quiet text), then the pitch ("The day" in plan order, "Look for", and one conditions
  · languages line that keeps … ([ADR](../architecture/decisions/20260827-the-divers-thread.md))
- **The diver's thread reads at one measure** (delivered 2026-08-28): Slice 7a of
  20260827-the-divers-thread (decision 1), the shell the rest of that ADR's slices compose inside.
  ([ADR](../architecture/decisions/20260827-the-divers-thread.md))
- **Clearwater's language mechanics** (delivered 2026-08-28): Slice 6a of
  20260827-clearwater-surface-language, the vocabulary the rest of that ADR's slices speak.
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **The shop home is the day's spine** (delivered 2026-08-28): `/shop/[shopSlug]` had two views over
  one set of evidence — ranked by urgency, or grouped by the departure each job held up — chosen by
  `?view=` and switched by a control on the queue, and between them they rendered one departure's
  title eight times down …
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- **One chrome spec — both shells wear the same bar** (delivered 2026-08-28): The staff app and the
  shopfront had two different headers — 69px of `bg-surface` at `z-30` and a shorter `bg-surface/95`
  at `z-40` — and because the staff one's height was content- driven, the only way to pin anything
  beneath it was to measure it and write …
  ([ADR](../architecture/decisions/20260827-clearwater-surface-language.md))
- <a id="the-guests-roster-becomes-one-grouped-ledger-delivered-2026-08-29"></a> **The Guests roster becomes one grouped ledger** (delivered 2026-08-29): The departure's Guests
  tab is one ledger card of hairline rows under group bands that own the state word and the count —
  **Still to clear**, **Ready**, **Waiting for a seat**, **Invited** — instead of a card stack with
  two visual grammars.
  ([ADR](../architecture/decisions/20260827-the-departure-is-two-working-surfaces.md))
- <a id="the-boat-manifest-becomes-an-instrument-delivered-2026-08-27"></a> **The boat manifest becomes an instrument** (delivered 2026-08-27): Slice 5a of
  20260827-the-departure-is-two-working-surfaces, the first slice of that ADR to land.
  ([ADR](../architecture/decisions/20260827-the-departure-is-two-working-surfaces.md))
- **The gear register — the shop's own fleet, reservations, and service clocks** (delivered
  2026-08-20): Roadmap §3's M5 reversal, accepted and built on the product owner's instruction
  (20260815-minimal-gear-register and its 2026-08-20 amendment).
  ([ADR](../architecture/decisions/20260815-minimal-gear-register.md))
- **Imported payment and receipt history remains evidence, not a synthetic order** (delivered
  2026-08-16): The contact importer can now carry a prior system's payment, refund, receipt, and
  source Stripe reference rows without pretending the current shop issued or confirmed them.
  ([ADR](../architecture/decisions/20260816-imported-payment-history-is-evidence.md))
- **A diver can ask for a date, and the shop has somewhere to read it** (delivered 2026-08-14):
  Asking a shop to run something on a day that is not on the board is an ordinary request, and
  DiveDay answered it in one place and badly: course pages carried a composer whose only timing
  field was free prose, the schedule page had nothing at all, and no …
  ([ADR](../architecture/decisions/20260814-a-date-request-is-a-course-inquiry.md))
- **Review moderation states its case, and a curated record loses its star rating** (delivered
  2026-08-13): A shop could hide any review with one unrecorded tap, and the average over what
  survived went out as schema.org `aggregateRating` — the field a search engine renders as stars
  beside a result. ([ADR](../architecture/decisions/20260813-review-moderation-has-a-floor.md))
- **A shop chooses whether it is in search results** (delivered 2026-08-13): Creating a shop
  published it to Google, with no step in between and no switch anywhere: the sitemap query filtered
  on `is_demo` and nothing else, so a trial shop's half-typed schedule was crawled on its first
  afternoon, and a shop that evaluated DiveDay and …
  ([ADR](../architecture/decisions/20260813-search-listing-is-a-choice.md))
- **A shop-cancelled departure returns the money by itself** (delivered 2026-08-13): DiveDay
  automated the refund for the cancellation the *diver* causes and automated nothing for the two it
  causes itself. ([ADR](../architecture/decisions/20260813-shop-cancellation-refunds-itself.md))
- **A reader picks their own language** (delivered 2026-08-12): **The switcher DiveDay deliberately
  did not have.** Language was negotiated from `Accept-Language` alone, so a diver on a borrowed
  phone and a staffer whose laptop somebody else configured both read a language they might not,
  with nothing on the page to do …
  ([ADR](../architecture/decisions/20260812-reader-chosen-language.md))
- **Dive-site briefings: uploads, terrain, and a site's own bottom time** (delivered 2026-08-12):
  **Photos are files now, not pasted links.** The three URL boxes on a site briefing (satellite map,
  route image, and the one-per-line gallery) are file inputs — the same shape the course editor has
  used since CR-011. ([ADR](../architecture/decisions/20260724-dive-site-media-ingestion.md))
- **The course catalog and its "get in touch"** (delivered 2026-08-12): **Divers get the agency
  toggle staff already had.** `/s/<slug>/courses` reads one agency's ladder at a time with a
  PADI/SSI tab strip, the same `AgencyTabs` the staff roster wears — the catalog sorts in
  *progression order*, which only means anything inside …
- **The departure log moves to the evening** (delivered 2026-08-12): See the Departure log entry
  below: the "incident-ready export" is the **departure log**, generated from close-out rather than
  from the manifest header a crew works at the rail. ([Departure
  log](#departure-log-delivered-2026-08-04-moved-and-renamed-2026-08-12))
- **Surface consolidation — fewer, obvious places to go** (delivered 2026-08-06): Eleven PRs
  (#397–#413) against one finding: staff surfaces answering the same question at two URLs.
  ([ADR](../architecture/decisions/20260804-day-closeout.md))
- <a id="the-2026-08-02-reviews-data-i18n-and-telemetry-residue-delivered-2026-08-06"></a> **The 2026-08-02 review's data, i18n and telemetry residue** (delivered 2026-08-06): The buildable
  tail of the same review.
  ([ADR](../architecture/decisions/20260806-destructive-migration-guard.md))
- <a id="the-2026-08-02-reviews-operations-testing-and-payments-residue-delivered-2026-08-06"></a> **The 2026-08-02 review's operations, testing and payments residue** (delivered 2026-08-06): Ten
  findings closed together, all of them the same species: a mechanism that was written down
  correctly and never proved, or arithmetic that described a system nobody had built.
  ([ADR](../architecture/decisions/20260806-real-postgres-ci-job.md))
- **Dive sites and dive briefings, reconciled** (delivered 2026-08-05): A shop owner read "a
  two-tank dive with one dive site and 2 dive briefings" and could not tell whether the app was
  confused or they were. ([ADR](../architecture/decisions/20260719-trip-dive-briefings.md))
- **Trip surfaces after a walk-through** (delivered 2026-08-04): A product-owner pass over the boat
  loop, mostly subtraction.
  ([ADR](../architecture/decisions/20260804-crew-roll-call-is-per-person.md))
- **Weather blow-out cancellation cascade** (delivered 2026-08-04): The brainstorm's Revenue And
  Recovery big bet, first slice. ([ADR](../architecture/decisions/20260804-blowout-cascade.md))
- **Buddy teams in roll call** (delivered 2026-08-04): Staff group a departure the way it will dive,
  and roll call stops being a flat list: when someone is back aboard and someone on their team is
  not — the state a real deck watches for — that person's row and the checkpoint panel both say so,
  loud after a dive … ([ADR](../architecture/decisions/20260804-buddy-teams.md))
- **Scheduled backup export to shop-owned storage** (2026-08-04): Roadmap §1's first remaining
  bullet, delivered: every week a shop's full export bundle — the same documented CSVs, README, and
  bundled photos as the on-demand download, with the shop-wide `trips.ics` calendar riding along —
  lands in an S3-compatible bucket …
  ([ADR](../architecture/decisions/20260804-shop-owned-backup-export.md))
- **End-of-day close-out — the "everyone is home" ritual** (2026-08-04): The brainstorm's end-of-day
  close-out, delivered as Today's evening mirror at `/shop/<slug>/close-out`: every departure of the
  shop-local day judged by its head count (read off `listRollCallGaps`, never re-derived), today's
  unresolved queue rows each given an … ([ADR](../architecture/decisions/20260804-day-closeout.md))
- **Departure log** (delivered 2026-08-04, moved and renamed 2026-08-12): **One tap on a departure
  produces the document a shop hands to authorities or insurers.** From close-out, "Generate log"
  opens a staff-only, print-optimized page (`/shop/<slug>/trips/<id>/log`) assembling the
  departure's recorded facts: the manifest roster …
  ([ADR](../architecture/decisions/20260804-incident-export-owner-gate.md))
- **Seat claim links for party bookings** (delivered 2026-08-04): The first slice of the
  group-organizer bet: every party seat beyond the organizer's own gets a claimable bearer link, so
  the people the shop has never met stop being names the organizer typed.
  ([ADR](../architecture/decisions/20260804-seat-claim-links.md))
- <a id="the-2026-08-02-reviews-last-buildable-residues-delivered-2026-08-06"></a> **The 2026-08-02 review's last buildable residues** (delivered 2026-08-06): The tail of the
  2026-08-02 review: the residues that were still an agent's to close, plus the half of OPS-4 the
  owner unblocked by creating the mailbox.
  ([ADR](../architecture/decisions/20260803-processor-erasure-obligations.md))
- <a id="the-2026-08-02-reviews-engineering-queue-delivered-2026-08-03"></a> **The 2026-08-02 review's engineering queue** (delivered 2026-08-03): The Medium and Low
  engineering items the 2026-08-02 review still carried below its top findings.
  ([ADR](../architecture/decisions/20260803-booking-payment-events.md))
- **Booking-and-diver UX pass: multi-day departures, one door per destination** (2026-08-03): A
  batch of fixes from a walk through the staff app, plus the two features the walk turned up as
  genuinely missing.
- **A shop's water-temperature unit is its own setting** (2026-08-03): `shops.temperature_unit`
  (`celsius` | `fahrenheit`, default Celsius) replaces the derivation that read the unit off
  `depth_unit`.
  ([ADR](../architecture/decisions/20260730-site-depth-and-diver-age-surfaces.md#amendment-2026-08-03--the-temperature-unit-is-a-sibling-setting-not-a-reading-of-this-one))
- <a id="the-2026-08-02-review-payments-data-and-crew-residuals-delivered-2026-08-03"></a> **The 2026-08-02 review: payments, data, and crew residuals delivered** (2026-08-03): The six
  findings the 2026-08-02 review still carried in its top ten after the first delivery below —
  **PAY-M1, PAY-M3, DATA-M1/M2, the two DATA-H1 engineering residuals, DOM-M3 and the DOM-H1
  residue**. ([ADR](../architecture/decisions/20260803-processor-erasure-obligations.md))
- <a id="the-2026-08-02-comprehensive-review-fourteen-top-findings-delivered-2026-08-02"></a> **The 2026-08-02 comprehensive review: fourteen top findings delivered** (2026-08-02): All
  fourteen rows of "the findings that matter most" in the 2026-08-02 ten-lens review — three
  Criticals and eleven Highs — plus two further queue items and a set of defects the required
  reviews found in the new work.
  ([ADR](../architecture/decisions/20260802-dsd-instructor-manual-ratio.md))
- **The keyboard focus ring passes WCAG 1.4.11 in every palette** (2026-08-02): The first of the
  three deferred accessibility contrast tasks.
  ([features/roadmap.md](features/roadmap.md#accessibility-contrast-fixes-blocked-on-a-color-guide-decision))
- **UX persona review — fifteen personas delivered** (2026-07-30 → 07-31): The 165-task persona
  walkthrough closed out; the vast majority shipped across PRs #268–#280.
  ([ADR](../architecture/decisions/20260731-shop-currency.md))
- <a id="specialist-optimization-audit--security--privacy-delivered-2026-08-01"></a> **Specialist optimization audit — security & privacy delivered** (2026-08-01): Continuing the
  specialist optimization audit (now archived — every lens shipped or moved out): six of the seven
  security/privacy (§5) findings shipped, each with a `security-reviewer` pass per the repo's hard
  rules. - **Blob object keys use a CSPRNG.** …
  ([ADR](../architecture/decisions/20260801-distributed-rate-limit-store.md))
- <a id="specialist-optimization-audit--accessibility-non-contrast-items-and-ci-dedup-2026-08-01"></a> **Specialist optimization audit — accessibility non-contrast items and CI dedup** (2026-08-01):
  Continuing the specialist optimization audit: developer/agent experience (§8) is now fully
  delivered, and three of the six remaining accessibility (§3) tasks landed.
  ([ADR](../architecture/decisions/20260801-axe-core-playwright-a11y-scans.md))
- <a id="specialist-optimization-audit--five-lenses-delivered-2026-07-31--08-01"></a> **Specialist optimization audit — five lenses delivered** (2026-07-31 → 08-01): Five of the eight
  lenses of the specialist optimization audit shipped in full. ([specialist optimization
  audit](archive/specialist-optimization-audit-20260731.md))
- **List pagination and query bounding** (delivered 2026-07-30): **Cursor pagination reaches the
  waiver integrity audit and the staff reviews queue** — both now page with the same opaque keyset
  cursor (`src/db/cursor.ts`) that the diver roster and schedule board already used, showing a "Show
  more" link instead of either an …
- **Calendar subscriptions, feature modules, and the copy ratchet** (delivered 2026-07-30): **Staff
  calendar subscriptions** — a captain or instructor subscribes to their DiveDay departures from
  Google, Apple, or Outlook via a read-only iCalendar feed at `/calendar/<token>.ics` (`webcal:`
  form offered too). ([ADR](../architecture/decisions/20260730-calendar-feed-subscriptions.md))
- **Schedule builder, catalog paths, and the diver-copy completion** (delivered 2026-07-30): **The
  schedule *is* the builder** — staff add a departure inline under any day, slide one to another day
  or time, copy it forward, or take an untouched one off, without leaving
  `/shop/[shopSlug]/schedule`.
  ([ADR](../architecture/decisions/20260730-schedule-builder-and-course-paths.md))
- <a id="growth-layer-reviews-discounts-seo-and-languages-delivered-2026-07-29"></a> **Growth layer: reviews, discounts, SEO, and languages** (delivered 2026-07-29): **Verified diver
  reviews** — a diver rates their day (and optionally writes) from their own post-trip recap link,
  so every review provably comes from someone who was on the boat.
  ([ADR](../architecture/decisions/20260729-verified-diver-reviews.md))
- **Diver experience and growth completion** (delivered 2026-07-29): **Plan and share the dive** —
  every public trip offers a portable `.ics` calendar event, mapped directions when a location
  exists, and native share/copy-link controls; Discover Scuba explains how a giver can book and pay
  for the recipient without creating an …
- **Operations integrity and staffing** (delivered 2026-07-29): **Staffing coverage view** —
  owner/manager shift planning shows working staff, teach/crew/captain capabilities, scheduled-trip
  coverage gaps, and keeps trip crew assignment as the boarding authority. - **Tamper-evident waiver
  records** — newly signed and …
  ([ADR](../architecture/decisions/20260729-staffing-waiver-audit-and-localized-copy.md))
- **Foundation and spine (M0–M1)**: **Tooling, CI, agent layer, design tokens** — the base
  everything leans on. ([ADR](../architecture/decisions/0005-database.md))
- <a id="bookings-m2"></a> **Bookings (M2)**: **Staff scheduling + management** — schedule trips (local-time entry, capacity,
  validation), edit/cancel/reinstate, crew assignment, diver roster. - **Public party booking** — no
  account, up to six named divers, transactional capacity enforcement …
  ([ADR](../architecture/decisions/20260720-course-single-visibility-state.md))
- **Waivers (M3)**: **One versioned release per shop** — each edit is a new immutable version;
  signed records retain the exact title/version/text. - **Pre-arrival expiring completion links** —
  only a SHA-256 token hash stored; mobile-first typed-consent flow with saved progress …
  ([ADR](../architecture/decisions/20260721-waiver-sign-once.md))
- **Cert checks (M4)**: **Cards captured pending** — agency, level, number, optional expiry; new
  evidence is never implicitly trusted.
  ([ADR](../architecture/decisions/20260811-retire-the-digital-card.md))
- **Payments (Stripe Connect)**: **Payment readiness** — `booking_payments` + per-trip
  `requires_payment` add a `payment_due` blocker to the shared roll-up (payment-readiness). -
  **Stripe Connect + orders/invoices** — shops authorize their own Standard account via OAuth; staff
  build orders … ([ADR](../architecture/decisions/20260718-payment-readiness.md))
- <a id="rental-fit-and-trip-prep-m5"></a> **Rental fit and trip prep (M5)**: **Gear inventory removed** — DiveDay tracks sizes, not
  individual items; assignments and service history were removed outright. - **Rental fit per
  diver** — a shop-scoped size record; never reserves, never replaces a dock-side fit check.
- **Boat manifests (M6)**: **Derived per-trip manifest** — every active booking with shared
  readiness, rental fit, mix, emergency contacts, and crew; missing evidence is a visible blocker,
  never an omission. - **Sunlight/phone roll call** — large Boarded / Not boarded controls; a …
  ([ADR](../architecture/decisions/20260718-offline-manifest-snapshots.md))
- <a id="operational-surfaces-m7"></a> **Operational surfaces (M7)**: **Shop-owner workspace nav** — Today, Divers, Schedule primary;
  prep/planning/business under More (shop-owner-workspace). - **Today work queue** — a departure
  board plus a ranked week of jobs (blocked divers, missing rental fit, unverified nitrox, unstaffed
  … ([ADR](../architecture/decisions/20260719-shop-owner-workspace.md))
- <a id="ux-arc--making-the-surfaces-act-delivered-2026-07-23"></a> **UX arc — making the surfaces *act*** (delivered 2026-07-23): The 2026-07-21 UX audit found the
  surfaces existed but only *pointed* instead of *doing*.
  ([ADR](../architecture/decisions/20260821-the-ready-page-asks-once.md))
- **Section 7 follow-ons + Delight backlog** (delivered 2026-07-23): The roadmap's §7 smaller
  follow-ons and the whole open Delight backlog shipped: - **Series-wide edit, cancel, and rolling
  horizon** — a "Repeating series" section on the trip page applies one date's template across the
  run, cancels every upcoming date at …
  ([ADR](../architecture/decisions/20260719-recurring-trip-series.md))
- **Owner reporting** (delivered 2026-07-23): **"How's your month" dashboard** at
  `/shop/[shopSlug]/reports` — revenue collected, bookings, seat fill, and waiver completion for the
  trips that sailed, with a per-trip breakdown and month navigation.
  ([ADR](../architecture/decisions/20260723-owner-reporting.md))
- <a id="staff-role-authorization-delivered-2026-07-24"></a> **Staff role authorization** (delivered 2026-07-24): **Real role boundaries on payment settings,
  refunds, waiver templates, diver deletion, and trip configuration** — five predicates in
  `src/lib/authz.ts` (`canManagePaymentSettings`, `canRefund`, `canManageWaiverTemplates`,
  `canDeleteDiver` → owner/manager …
  ([ADR](../architecture/decisions/20260724-role-authorization.md))
- **Account lifecycle emails** (delivered 2026-07-26): **Welcome, verify-email, and password reset**
  — `/onboard` now sends a welcome note and a verify-email link right after account creation;
  `/forgot-password` issues a reset link (enumeration-safe — always the same generic response) and …
  ([ADR](../architecture/decisions/20260725-account-lifecycle-emails.md))
- **Staff invite accounts** (delivered 2026-07-26): **Team management at
  `/shop/[shopSlug]/settings/team`** — an owner/manager invites a named person by email with one or
  more staff roles; the invitee gets an emailed link to `/invite/[token]` to set their own password
  and land signed into the shop.
  ([ADR](../architecture/decisions/20260725-account-lifecycle-emails.md))
- <a id="schedule-embed-widget-delivered-2026-07-26"></a> **Schedule embed widget** (delivered 2026-07-26): **A shop can put its live booking calendar on
  its own website** — `?embed=1` on the schedule/trip pages renders a compact, chrome-light surface
  reusing the existing booking logic untouched; Settings → Website embed generates a copy-paste
  `<iframe>` snippet … ([ADR](../architecture/decisions/20260726-schedule-embed.md))
- **Abandoned pay-at-booking checkout recovery** (delivered 2026-07-26): **A diver who reserves a
  seat but doesn't finish paying gets a nudge email** — rides the existing daily reminders/recap
  cron (`GET /api/cron/reminders`), reconciles every candidate against Stripe before sending (a
  delayed webhook can leave a paid session …
  ([ADR](../architecture/decisions/20260726-abandoned-checkout-recovery.md))
- <a id="post-trip-review-request-delivered-2026-07-26"></a> **Post-trip review request** (delivered 2026-07-26): **A "Leave a review" section on the recap
  page** — one optional shop-level `shops.review_url` set once in Settings; the recap page renders a
  plain `target="_blank"` link to it when configured, nothing otherwise.
  ([ADR](../architecture/decisions/20260726-post-trip-review-request.md))
- <a id="post-trip-crew-tipping-delivered-2026-07-26"></a> **Post-trip crew tipping** (delivered 2026-07-26): **A diver can tip the crew from the recap
  page** — a full 100%-to-shop Stripe Checkout on the shop's own connected account, same
  merchant-of-record model as a booking checkout but tracked in a dedicated `tips` table so its
  simpler lifecycle never threads … ([ADR](../architecture/decisions/20260726-post-trip-tipping.md))
- <a id="diver-self-service-booking-cancelreschedule-delivered-2026-07-27"></a> **Diver self-service booking cancel/reschedule** (delivered 2026-07-27): **A diver can cancel or
  move their own unpaid booking from their readiness page** — `/ready/[token]` gains a "Need to
  change your plans?" section; reschedule books the destination trip *before* cancelling the source,
  inside one transaction, so a full or …
  ([ADR](../architecture/decisions/20260727-diver-self-service-cancel.md))
- **Last-minute fill promos** (delivered 2026-07-27): **Shop-wide last-minute list + Stripe-backed
  discount codes** — divers opt in from the public schedule page (name, email, an optional date
  range they're around), separate from the existing per-trip **wait list**.
  ([ADR](../architecture/decisions/20260727-last-minute-fill-promos.md))
- <a id="demand-crew-and-staff-context-delivered-2026-07-29"></a> **Demand, crew, and staff context** (delivered 2026-07-29): **Demand intelligence** — a full
  departure with a wait list of at least two divers or 25% of its capacity gets a calm prompt to add
  another boat or departure. - **Conflict-safe crew assignment** — overlapping ordinary trips now
  count as conflicts (not only …
- <a id="diver-selectable-checkout-upsells--rental-gear-delivered-2026-08-01"></a> **Diver-selectable checkout upsells — rental gear** (delivered 2026-08-01): **Rental gear
  selection moves ahead of the first checkout.** A shop that has priced any rental gear online
  (`hasAnyRentalPricing`) shows a per-diver gear step on the public booking form, right next to the
  party fields — checkboxes for every offered item plus …
  ([ADR](../architecture/decisions/20260801-checkout-upsells-rental-gear.md))
- **Simplification rulings** (2026-07-19 → 20 audit): The cleanup audit executed in full; its
  durable "don't re-litigate this" rulings — separate diver and staff trip pages, per-test PGlite,
  split dive-site helpers, retained superseded ADRs — live in architecture/overview.md.
  ([ADR](../architecture/overview.md#settled-shape-decisions))
- <a id="contextual-home-screen-entry-built-2026-11-10"></a> **Contextual home-screen entry** (built 2026-11-10): Slice 19e of ADR 20260907-in-your-hands,
  recovered by #4233, adds one quiet row after the Logbook’s operational work on supported staff
  phones and tablets. ([ADR](../architecture/decisions/20260907-in-your-hands.md))
- <a id="staff-passkeys-built-2026-11-10"></a> **Staff passkeys** (built 2026-11-10): Slice 19a of ADR 20260907-in-your-hands, recovered by
  #4232, adds staff-only passkey sign-in and named key management under My account → Security.
  ([ADR](../architecture/decisions/20260907-in-your-hands.md))
