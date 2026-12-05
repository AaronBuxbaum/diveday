# Surfaces

One entry per significant surface, carrying the five answers from
[the holistic pass](principles.md#the-holistic-pass-run-it-before-any-checklist) and nothing else.

The pass has always required its answers "in writing" and never said where, so exactly one surface in
this repo had ever recorded them (issue #825). Everywhere else the thinking evaporated when the
session that did it ended, and the next reviewer started from a screenshot.

## What belongs here

An entry when a surface is **significant** — the same judgment that decides whether something needs
an ADR. A page a shop lives in, a flow a diver is walked through, a marketing page carrying an
argument. Not a document per route, and not a required artifact on every pull request.

An entry is five sentences. If it is longer, it is drifting into the kind of description the code
already carries.

## Two things to copy from the one instance that worked

The shop home is the only surface whose one idea was written down before this file existed, and it
worked for two reasons worth generalising:

- **State it next to the code when it constrains the code.** `RoleOrientationCard`'s doc comment
  defers to the page's one idea *by name* — "the page's one idea is the queue, and a tinted
  orientation box above it…". That is more useful to whoever edits that component than any document.
- **Pin it with a test where it is load-bearing.** `RoleOrientationCard.test.tsx` fails if the
  orientation box out-ranks the queue. A one-idea statement a test enforces cannot rot.

So an entry here is the index; the constraint lives beside the code it constrains.

## Entries

### Device text size — shared root, manifest and public forms

**Slice [19d / #4234](https://github.com/AaronBuxbaum/diveday/issues/4234), 2026-11-10** ([ADR 20260907-in-your-hands](../architecture/decisions/20260907-in-your-hands.md)).

- **One idea:** the same working surface at the device's readable type size, never below its floor.
- **The arriving question:** names, safety states and form labels remain the answer at larger sizes.
- **Controls that dissolved:** there is no new text-size setting; the supported device supplies it.
- **Remove first:** nothing is added to the surface, and unsupported readings change nothing.
- **Composition:** existing rows and forms wrap; an oversized public header scrolls its excess
  above the viewport instead of covering the form, while oversized safety counts remain in page
  flow with full-width names rather than hiding content in nested scrollers; narrow checklist,
  status and departure tracks stack their marks rather than break ordinary words into columns.
  No text or target shrinks. Mac WebKit and simulated body readings are the available evidence;
  an actual iPhone system-setting change remains unmeasured.
- **Final correction review, 2026-11-11:** missing-name warnings use padded rounded panels,
  both upcoming and completed departure times keep AM/PM whole, and scaled Settings headers,
  branding fields, previews and badge choices stack at their actual text measure. Independent
  review accepted warning panels at390/1280, Settings at1024, departure times at390 and
  ordinary-size manifest/settings controls. These are simulated readings and selected surfaces,
  not a claim that every page or physical iPhone setting was tested.

### The shop home — `/shop/[shopSlug]`

**Proposed 2026-09-18** ([ADR 20260918-nothing-to-explain](../architecture/decisions/20260918-nothing-to-explain.md), [canvas](canvases/20260918-nothing-to-explain/README.md)): on a floor with no decoration, no eyebrow, no greeting and one shell, the home is a large title over the day's boats — each a group whose first row is the boat (A), a title with its count at the end over hairline rows (B), or four figures in tiles over A's groups (C). Pending H-20260918-three-directions-inset-b, one call: A · Inset, B · Glass or C · Figures. Superseded 2026-09-19.

**Decided 2026-09-19 (H-20260919-physical-thing-diveday-day)** ([ADR 20260919-one-idea](../architecture/decisions/20260919-one-idea.md), [canvas](canvases/20260919-one-idea/README.md)). Three whole products were drawn: the home is the thing the app is — the day under the sky at the shop's own hour, the boats on the hours they leave and the needs under each (I · Tide); today's boats as coloured hulls with their seats, stacked, the shop's card last (II · Deck); the shop's own water with today's tracks and the day as a sheet over it (III · Chart). No tabs, no More, no dock under any of them. **The pick: I · Tide** — the home is the day: the sky at the shop's own hour, the boats on the hours they leave, the tide under them, a line for now, and the needs under each departure.

**Shipped 2026-09-20, the evening says what the day made** (issue #1930; ADR 20260919-one-idea's decision I · Tide, "money is what the day made"). The evening close gains one money reading — the day's takings, as a figure with tips beside it — **above** the closing block and inside nothing, under the same condition that block renders under. `ClosingBlock`'s charter is two things and nothing else, so a figure inside it would have amended ADR 20260827-clearwater-surface-language decision 4 by implication; a reading is not an act, and Aaron decided the sibling placement in session that day. It is `getMonthlyReport` over `shopDayBounds` — the month's own derivation with narrower bounds, never a second query, so the day and `/reports` cannot disagree. Gated on `canPersonViewShopReports` against live role rows: a captain closing out a Saturday sees the evening exactly as before, with nothing in that slot and no notice that a number was withheld. A day that took nothing says nothing.

**Shipped 2026-09-17, the floor's first row** ([ADR 20260911-clear-the-deck](../architecture/decisions/20260911-clear-the-deck.md) §1, "the door" — the one row of that floor that may start on the ADR alone):
a row's own tap is its only door. The nine trailing "Open …" verbs are gone from the spine, the desk, the draft row and the first-morning checklist; what is left on a door row is the chevron `LedgerRow` already drew, and the destination is still named on the stretched overlay for a screen reader. A trailing verb survives only where it *is* the fix — a waiver send, a wait-list invite, an invoice resend, "Keep it", the closing block's own link beside a Dismiss demoted to ghost weight. Two tests in `DaySpine.test.tsx` hold it: no row that is itself a link may contain a second link, and a door's name may be spoken but never drawn. Shipped in the same pass: the desk's counting rows are their subject alone (the sentence under "3 messages are waiting on an answer" taught a feature already found); the units row states both guesses and what to do about them; a cancelled departure owes **one** row, not one per seat; the stuck-checkout row no longer prints a Stripe session id; the settled station draws one hairline between its parts instead of two; the plan-change clause is its own sentence on its own line; "Print the day" is the header's one action; and the first-bookable card and the role orientation never render together. The decoration (the band, the tile, the dial, the greeting) and `Badge` are untouched, pending H-20260911-six-consolidations-makes-diveday.

**Proposed 2026-09-11, six consolidations** ([ADR 20260911-clear-the-deck](../architecture/decisions/20260911-clear-the-deck.md), [canvas](canvases/20260911-clear-the-deck/README.md)):
the home loses its doors (a row's own tap is the door), its pills and chips (a state is a word), and — pending H-20260911-six-consolidations-makes-diveday b — its decoration (the band, the tile, the dial, the coral washes); what it is then organised by is the owner's pick among six concepts, each redrawing this surface: three words, the week, the desk and the boat, one field, the shop's card, the storefront itself. Round 2, the same day, redraws the surface beneath any of them — five candidates to replace Reef (Salt, Air, Headline, Their ink, Slate), each on the home and the counter — pending H-20260911-six-consolidations-makes-diveday e–h; round 3, the same day, draws one of them deep on the owner's word — Console, the instrument: the home's one readout is the countdown to the next boat, the day is a ladder of departures with their figures, every need a line with its state in a slot, daylight at the desk and depth after dark — pending H-20260911-six-consolidations-makes-diveday i–l; round 4 puts the countdown on a display, a seat gauge under every boat and a telemetry line at the foot, pending H-20260911-six-consolidations-makes-diveday m–o; round 5, on the owner's word that light must render light, prints the instrument on the app's own paper — Chart: the reading on a lit face, a boat as a sheet on the sand, the night palette as the one dark, glare as the crew's word at the rail — pending H-20260911-six-consolidations-makes-diveday p–r. Nothing ships from it until H-20260911-six-consolidations-makes-diveday is answered.

**Accepted 2026-09-07, the second look** ([ADR 20260907-in-your-hands](../architecture/decisions/20260907-in-your-hands.md), [canvas](canvases/20260907-in-your-hands/README.md)):
on a phone or tablet in a browser tab, staff see one quiet row after the current Logbook work, with an actual native install prompt or accurate supported-browser instructions; it makes no claim about saved or offline manifests, and installed, desktop, embedded or dismissed contexts render nothing.

**Proposed 2026-09-07** ([ADR 20260907-nothing-from-nowhere](../architecture/decisions/20260907-nothing-from-nowhere.md), [canvas](canvases/20260907-nothing-from-nowhere/README.md)):
on a phone the greeting folds into the header bar as the page scrolls, driven by the scroll position; a cleared row's neighbours slide into its gap; the station chip's count rolls; every row and chip answers a press in the frame the finger lands. Each renders the cut, the swap or the tap of today when it is not true.

**Shipped 2026-09-06** ([ADR 20260906-before-you-ask](../architecture/decisions/20260906-before-you-ask.md), [canvas](canvases/20260906-before-you-ask/README.md)):
the desk group carries one "Unfinished" row while a staff form draft exists, and none otherwise; the palette opened from here answers a diver, a day or a departure with the fact and its fix before the doors.

**Proposed 2026-09-04** ([ADR 20260904-reef-all-the-way-down](../architecture/decisions/20260904-reef-all-the-way-down.md), [canvas](canvases/20260904-reef-all-the-way-down/README.md)):
the station becomes a panel with the tile leading and one sentence per row; the band follows the shop's clock; one fact of scale on the day it is true; a stage chip when the crew set one; the evening counts divers and crew. The clock, the fact of scale and the stage chip wait on H-20260904-reef-go-all-way; the station as a panel waits only on the ADR.

**Reef, 2026-09-02** ([ADR 20260901-diveday-reimagined](../architecture/decisions/20260901-diveday-reimagined.md)):
the greeting is the one display moment on a staff surface (44/700, `ShopPageHeader`'s `display`);
the page top is the water band; every work row leads with its glyph; the head count is a dial in
`shallows`; the next boat's site mark carries the surface's one coral detail; the "First thing"
panel lifts the next boat's first blocking door above the spine; the morning's all-clear line
carries the green turtle; the two horizons are two tideline panels side by side.

- **One idea:** the work. What needs this shop today, in the order the day happens
  (ADR 20260720-today-work-queue; recomposed by
  [20260827-clearwater-surface-language](../architecture/decisions/20260827-clearwater-surface-language.md),
  decision 4).
- **The question it arrives with:** "what needs me before the first boat?" — answered on screen, by
  the summary sentence and the first station's rows, without a click.
- **Controls that dissolved:** the queue's rows *are* their own controls — each row's own link goes
  to the thing it is about, and since 2026-09-17 says so with a chevron rather than a verb — and the
  urgency/by-departure view switch is gone with the views it chose between. The page's only standing
  control is "Print the day" in the header, on a day that has boats on it.
- **Remove first:** nothing currently; the orientation card is already conditional on first-run and
  the good-news lines already render nothing when untrue (see
  [settled-questions.md](settled-questions.md)).
- **Composition:** **the day's spine.** Today's departures are stations in clock order, each owning
  its time, title, site, hull, crew, price and head count, with its own blockers and chores as
  ledger rows beneath it; a diver's open day-of help request is one neutral row on that departure,
  where the desk records a crew member after speaking with them and can mark the hand-off complete;
  work bound to no boat pools under "At the desk"; once every boat is settled the day's takings read
  beneath the stations, for a reader who may read money (there is no act of closing the day,
  removed 2026-10-05); tomorrow is a collapsed disclosure and
  the rest of the week one link to the board. A departure's facts are said once, at its station,
  instead of once per card.

**Amended 2026-10-26** (staff polish #3071). The header's outstanding-work summary opens and
focuses the existing nonempty Needs you queue. Arrange help opens beneath the person's full row,
with a 512px editor cap on desktop; assignment folds it, Change helper reopens the saved valid
choice, and refusals retain the attempted choice. Completion keeps Undo and the handled-request
disclosure reachable.

Enforced beside the code: `DaySpine.tsx` and `DayStation.tsx` defer to the ADR by name,
`DaySpine.test.tsx` pins the composition (including its silences and, since 2026-09-17, the door
rule), `FirstRunChecklist.test.tsx` pins the same rule on the first-morning ledger, and
`RoleOrientationCard.test.tsx` fails if the orientation box out-ranks the work or grows an emoji
back.

### The trip page — `/shop/[shopSlug]/trips/[id]`

**Approved 2026-11-14** ([ADR](../architecture/decisions/20261114-trip-folio-and-individual-deck.md), [#4527](https://github.com/AaronBuxbaum/diveday/issues/4527)): the Trip is a working folio whose four subjects are Guests, Equipment, The day and Record.
**Amended 2026-11-17** ([ADR](../architecture/decisions/20261117-trip-page-clock.md), [#4670](https://github.com/AaronBuxbaum/diveday/issues/4670)): the four subjects became five phases of one clock (Filling, Getting ready, Check-in, On the water, Wrapped up) plus Edit trip; each phase is one sentence, the fix list, then what else that phase needs.
The guest arrives with several independent requirements, so one selected folio shows every outstanding remedy and preserves booking relationships, arrival and equipment context.
A compact guest index opens the person, and Next guest needing attention continues the counter workflow without scattering controls across the whole roster.
Permanent rows expanded for every guest and a generic administrative card grid were considered and rejected; hierarchy comes from names, work and space.
Removing the guest's unresolved tasks would hide the job, while removing repeated settled detail makes the next action clearer; the Roll call door is the explicit transition to boat accounting.

**Proposed 2026-09-18** ([ADR 20260918-nothing-to-explain](../architecture/decisions/20260918-nothing-to-explain.md), [canvas](canvases/20260918-nothing-to-explain/README.md)): the four tabs become one page — the boat's facts, the needs and the roster as groups (A) or sections (B), or a ring of here of booked with five facts beside it over A's groups (C) — and Roll call is the page's one filled control or its floating capsule. Pending H-20260918-three-directions-inset-b, one call: A · Inset, B · Glass or C · Figures. Superseded 2026-09-19.

**Decided 2026-09-19 (H-20260919-physical-thing-diveday-day)** ([ADR 20260919-one-idea](../architecture/decisions/20260919-one-idea.md), [canvas](canvases/20260919-one-idea/README.md)). Three whole products were drawn: the departure is its hour with the strip zoomed to the voyage (I), its hull with every seat's initials and state (II), or its voyage on the chart with the legs as a timeline (III); one page, the roll call's tap untouched beneath. **The pick: Tide's hour with Deck's hull inside it** — the departure opens with its time over the sky and the strip zoomed to the voyage, then the seats laid out bow to stern.

**Reef, 2026-09-02:** the water band sits behind this header too — a wash, not a drawing. The
manifest beneath it keeps neither drawing nor coral (`illustration.test.ts`).

**Built 2026-08-29** — ADR
[20260827-the-departure-is-two-working-surfaces](../architecture/decisions/20260827-the-departure-is-two-working-surfaces.md)
(Accepted), drawn in
[its canvas](canvases/20260827-the-departure-is-two-working-surfaces/README.md). Slices 5d and 5e
now make Trip the canonical working surface: the compact About disclosure owns the departure facts,
and the roster ledger owns who is coming and what still needs attention. The historical Guests route
was deleted on 2026-10-03 (pre-pilot, no bookmarks to keep); the wait list is the trip page's
`#waitlist`.

- **One idea:** everyone who is coming, and whether they can. The roster *is* the page; what the
  dive is drops to a one-line summary that opens on request.
- **The question it arrives with:** "who still needs something before this boat sails?" — answered by
  the first group in the ledger, which is the only group carrying open work.
- **Controls that dissolved:** the filter chips (the groups do the filtering), the per-row Details
  caret (a row at rest is a name and a mark; open work is simply open), the Overview tab itself
  (a disclosure on this page), and `Add a diver` as a second page section (it is the ledger's
  terminal group, even when no one is booked yet). The masthead's own `Add diver` went with it in
  weight: it is a link-weight jump to that band, which keeps the act to one primary.
- **Remove first:** the Activity and Promote footer rows — kept only because a trip's history has no
  other home yet.
- **Composition:** one grouped ledger under a masthead, not a card stack — a roster is a list of
  people in states, and the state belongs to the group rather than repeated down every row; arrival
  guidance is authored beside Where we meet, while invite and add actions are its terminal
  bands, not detached forms.

**Amended 2026-11-08 (#1205, #1199):** course preparation answers the instructor's question,
"who still needs preparation, and what are we teaching next?" above the existing roster. It
summarizes the existing preparation categories and keeps one private departure note; it introduces
no second readiness decision. The note's secondary save leaves the roster's main action in place.
The roster remains the place to fix a student's missing evidence. Remove the preparation summary first if
it merely repeats a settled roster; the note still earns its place as the next teaching focus.

Conservation belongs after the departure facts in Details: "what measured action did this crew
record?" A record is a quantity with its unit, optional location and collection note, then an
in-place correction disclosure. The add disclosure owns the section's one primary action;
correction and deletion stay secondary, with Undo after deletion. No score, badge or inferred
environmental benefit is needed. The owner's Features switch removes this optional section and its recap facts together.

**Amended 2026-11-11 (#4252):** Details answers “what is this departure, and where can I correct its facts?” with one labeled ledger, including conservation records. Its category column is 11rem at small desktop widths and 13rem at large widths; the same labels stack above their values on a phone. Critical values and Edit/correction controls use the 16px base size; captions and recording timestamps retain their secondary size. The first action row stays inline until its actual contents no longer fit, when More holds those same controls. The footer says Cancellation and weather, or Repeating dates and cancellations, naming the rare actions it contains. After return the plan is read-only; Correct crew record and Correct dive safety record remain separate evidence corrections, and future repeating dates remain manageable. There is no extra conservation heading or second departure-facts card to remove. Filled production captures at 390, 820 and 1280 show the normal ledger, while 390/1280 captures show the opened plan/details editors and the returned conservation record/editor. The pixel probe found no flags across these four capture groups. The conservation add disclosure retains its section's one primary action; edit/delete stay secondary. This is a rendered Details review, not a visual signoff of all routes.

**Amended 2026-10-27 (S7, S3; #3141):** each Details row owns one subject and one explicit save. The plan edits dives and their operational kit/decompression/lunch facts; Where we meet edits the meeting point with optional arrival guidance disclosed; Timing owns dates, times and meeting days; Booking and payment owns seats, price, deposits and cancellation/minimum policy; Departure details owns title, description and trip tag. Boat/mode/self-guided controls stay with Boat & crew behind Edit boat, independently of the existing crew assignment controls. Per-dive site choices stay visible while secondary name, ride and descriptive fields disclose on request. Each save submits its own fields, and omitted facts are preserved from the locked current departure rather than a stale browser snapshot. The roster keeps its neutral Ready group, because boarding and counter check-in are independent; routine Not here confirmation sits inside the person's existing details, while blockers, late arrivals, turned-away facts and released-seat remedies stay in the open. Phone/desktop rendered-state review is required before this amendment is called visually verified.

**Amended 2026-09-17** (design review, "as rendered"). The About panel said every fact twice: five
label/value rows stating the plan, the conditions, who can book, the boat and crew and the repeat,
then five headed sections below them restating the same five subjects, each with its own summary
prose and its own `Edit …` disclosure, then three full-width series buttons and two destructive
ones, every one of them carrying a standing caption. About fifteen controls and eight captions for
five facts.

- **One grammar:** a row *is* its own disclosure. The label and the settled value are the summary,
  the editor opens in place beneath it, and there is no headed duplicate of anything. A row opens
  itself when its editor has an outcome to show, when the state is fail-closed (no requirements row
  at all), or when its subject has open work — the crew row does that, which is what keeps the
  pulse's "needs an instructor" link landing on something.
- **Controls that dissolved:** the five section headings and their five `Edit …` disclosures (the
  row carries both), the summary prose above each form (it restated the form directly below it),
  and the standing captions under the rare acts.
- **Collapse the rare path:** `Apply this date's details to every upcoming date`, `Stop repeating`,
  `Cancel every upcoming date`, `Weather blow-out…` and `Cancel this departure` are one closed
  `More for this departure` list at the foot of the panel — a single column of `link` and
  `danger-ghost` items with no captions. Each consequence sentence moved into the confirm or the
  page that item opens; the two irreversible series writes and the departure cancel keep a blocking
  `InlineConfirm`, and stopping a repeat has none because the control opposite it puts the run back.

**The long page, deliberately — decided 2026-09-20 (Aaron, in session; issue #1924).** Since slice
23c folded the packing list in, this is the tallest surface in the app by a wide margin:
`departure-load-out-handed-over` captures at **12,340px at 390** and **8,605px at 1280**, against
roughly 2,500px for the shop home. The visual suite's phone is 390×844, so that is about fifteen
screens of scrolling, and about eleven on its 1280×800 desktop.

`.claude/rules/e2e.md` says a surface that screenshots enormous is telling you the page is
unbounded, and the fix belongs in the product. **Here it does not.** A packing list *is* a long
document; the fold was the point of 23c; and the two halves are one job — who is aboard, then what
to pull for them. A crew member working down a boat scrolls anyway, and what they had before the
fold was a second page and a tab strip to reach it.

Not taken: collapsing the list's lower sections (tanks, sizes, staff fit, support, kit,
assignments) behind disclosures. That puts a lid on the half somebody arriving at `#packing-list`
came for, to answer a number rather than a complaint. Also not taken, and never: shrinking the
visual capture so the number reads smaller — that hides the measurement instead of answering it.

So the height is expected. **Measure it again when the page gains a part, not when it merely grows
with a shop's fleet** — the assignments table scales with the register rather than with this
departure, which is the one thing here that could turn a long page into an unbounded one.

### The boat manifest — `/shop/[shopSlug]/trips/[id]/manifest`

**Approved 2026-11-14** ([ADR](../architecture/decisions/20261114-trip-folio-and-individual-deck.md), [#4527](https://github.com/AaronBuxbaum/diveday/issues/4527)): Deck answers “who am I recording now?” with one full name and one large action.
The routine home, person and receipt each fit one phone viewport; selecting, skipping and Next create no evidence, and every recording concerns exactly one named guest or crew member.
The receipt keeps that person's name until the captain advances, preventing an ordinary double tap from recording the next person.
A permanent roster and named batch confirmation were rejected; counts are derived, buddy planning stays in Edit trip, and history, timing and reference details open when needed.
Missing or conflicting evidence takes priority and remains unresolved until explicitly reconciled, so removing that attention would change the meaning while removing routine admin chrome does not.

**Proposed 2026-09-18** ([ADR 20260918-nothing-to-explain](../architecture/decisions/20260918-nothing-to-explain.md), [canvas](canvases/20260918-nothing-to-explain/README.md)): the checkpoint card, the five stage chips, the three-way switch and the disclosure above the first name become the count and one line — at 34px in a group (A), at 44px under a floating bar (B), or as a ring that closes when everyone is aboard (C) — then the one still to call, then everyone aboard, one circle per name; glare is a word in the bar. Pending H-20260918-three-directions-inset-b, one call: A · Inset, B · Glass or C · Figures. Superseded 2026-09-19.

**Decided 2026-09-19 (H-20260919-physical-thing-diveday-day)** ([ADR 20260919-one-idea](../architecture/decisions/20260919-one-idea.md), [canvas](canvases/20260919-one-idea/README.md)). Three whole products were drawn: the roll call is the same picture as boarding — under Deck it is tapping the seats on the hull, under Tide and Chart the count leads and the names follow, one circle per name; glare is the crew's word in every case. **The pick: Tide**, so the count leads and the names follow, with the hull above them on a boat departure.

**Proposed 2026-09-04** (same ADR and canvas): a catch-up strip and a five-word stage strip at the top, the blocked word on the row, no drawing, coral or motion.

**Reef, 2026-09-02:** no drawing and no coral, mechanically — `src/components/illustration/illustration.test.ts`
walks `src/app` and `src/components` (the offline manifest lives in the second) for both. The
roll call's glass fills with `shallows`, the token minted for a fill that carries no fact.

**Built** — same ADR and canvas, slice 5a, delivered 2026-08-27
([shipped.md](../product/shipped.md#the-boat-manifest-becomes-an-instrument-delivered-2026-08-27)).
The design's whole argument is that this surface is worked *on a boat*, one-handed and wet, so its
content is tiered by when it is needed at the rail.

- **One idea:** the head count. Names, one big tap each, and how many are still to call.
- **The question it arrives with:** "who is not aboard yet?" — answered by the count above the
  list and the rows themselves; the names are never printed twice (Aaron, 2026-10-05).
- **Controls that dissolved:** the two-button cluster per row (one circle whose fill *is* the state),
  the per-row pair of disclosures (one person panel), the checklist card and the device housekeeping
  card (one line each). The emergency band is the one piece still standing — it moved below the roll
  call rather than behind a `⋯`, which is slice 5c's.
- **Remove first:** nothing on the phone — it is already down to names, taps, and the count. On
  desktop, the audit line per row, if a dockside reader turns out not to want it.
- **Composition:** an instrument, not a console — a count that leads at 44px, a list that is mostly
  names and circles, and everything rare deliberately one tap away or ashore.

Two rules here are load-bearing, and both are now pinned beside the code: a destructive roll-call
claim is never a single tap, and no danger tone renders at a checkpoint where nothing has been
recorded. `RollCallControls.tsx` defers to the ADR by name and `DiverRollCall.test.tsx` fails on
either.

**Reviewed 2026-10-21, offline total persons** (#2742): the one idea is a head count the crew
can trust without signal. The question is how many people are aboard relative to the permitted
total, answered below the count tiles with actual people, the limit, and crew explicitly included.
The warning adds no controls, and boarding remains on each person's row. Nothing in the warning is
removable, because the booked-or-named total and the currently aboard total are distinct facts.
The composition keeps the exception in the count sequence above the ledger.

**Reviewed 2026-10-21, pairing cautions** (#2807): the one idea is a count-led manifest whose team
exceptions are visible where the crew can act on them. The question is which team needs a human
check, answered on the team and by a named re-pair instruction beside the boarded teammate.
Existing team actions remain beside their member chips, with no warning-specific button.
Each caution earns its place because course, age, clearance, and a buddy staying ashore carry
different consequences. The team ledger stays the composition, and its caution opens with the team.

**In review 2026-11-12, conflicting saved marks** (#4418): the one idea is a head count
whose conflicting reports stay visible until crew check the person. The arriving question is
which marks disagree and who needs checking, answered beside that person's live or saved roll
call with both original statements rather than an apparently settled count. Compatible marks
need no new control; only an actual conflict exposes the three possible crew decisions beside
its evidence, with confirmation before the selected decision is recorded. Removing the original
statements or the explicit decision would hide uncertainty, so both stay; repeated sync machinery
does not earn a separate panel. The composition extends the existing name-and-count ledger with
an evidence list at the affected person, keeping ordinary roll call quiet instead of adding a
second dashboard. Phone and desktop, live and saved-copy states are captured separately; these
browser simulations do not establish physical-device or at-sea usability.

### The departure log — `/shop/[shopSlug]/trips/[id]/log`

**Reviewed 2026-10-21, preserved boat identity** (#2727): the one idea is a departure record whose
retained boat evidence stays identifiable after reassignment. The reader's question is which boat
the papers describe, answered by the retained name, capture time, and an explicit mismatch warning
before the facts. Print/save remains the document's one action, and the warning needs none of its
own. Neither the historical name nor the mismatch sentence can be removed without making the
record easier to mistake for today's assignment. The warning belongs between the evidence's
identity and its fact list in the document's existing sequence.

### The schedule board — `/shop/[shopSlug]/schedule/board`

**Shipped 2026-09-20, the week is the whole board** (issue #1923, finishing slice 23f of [ADR 20260919-one-idea](../architecture/decisions/20260919-one-idea.md)). The vertical day stream is gone and the week renders at every width: a day is a row on a phone and a row on a desk, so there is no `xl` floor left to declare and no second composition of the same departures. What the stream carried alone came up first, because deleting it otherwise takes the question a manager opens the board on a Thursday to answer — *which boat has no divemaster* — off the board with nothing going red for it. The hull follows the site on the meta line (a shore or pool session says so in its place); the crew prints on its own line, and only on the departures that differ from the week's habit (`src/lib/crew-and-boats/usual-crew.ts`, which is where that rule lives now that one composition asks it). A course bar prints no crew line — its meta already names the instructor. The day header still pins under the chrome bar, as ADR 20260827-clearwater-surface-language's decision 10 requires; it moved to the week rather than going down with the stream. The board pages by `?week=` and by nothing else: the cursor pager and its `?after=` went too, and reaching past this week is the pager's own step. **The wind left with the stream** and is not back — filed as #1936 rather than restored by reflex, because a row a manager cannot act from is what the density was bought to avoid.

**Shipped 2026-09-06** ([ADR 20260906-before-you-ask](../architecture/decisions/20260906-before-you-ask.md), [canvas](canvases/20260906-before-you-ask/README.md)):
the add panel opens filled from what the shop ran on that weekday over the last six weeks, under one sentence saying so, every value an ordinary field and the crew as chips (H-20260906-diveday-fill-already-knows c); the pattern's second boat is offered as a row and never added on its own; a shop with no history, or a panel opened with a draft, a course, a site or a request, sees the panel it always did.

**Reef, 2026-09-02:** every departure's site mark, drawn in the line alone — the board has no one
boat to give the coral detail to, so none carries it.

**Shipped 2026-08-28 (desktop only)** — slice 6e of ADR
[20260827-clearwater-surface-language](../architecture/decisions/20260827-clearwater-surface-language.md),
drawn in [its canvas](canvases/20260827-clearwater-surface-language/README.md). The stream stayed
below `xl` (1280px) until 2026-09-20; see the entry above.

- **One idea:** the shape of the week — where the boats are, and where they aren't.
- **The question it arrives with:** "what does my week look like?" — answered in one screen of
  seven columns rather than seven screens of scroll.
- **Controls that dissolved:** none new; the row's `⋯` menu and per-day "+ Add" carried over — the
  menu's panels open full width beneath the grid, because a move form is two date/time fields and
  a 160px column is not a form.
- **Removed 2026-09-17:** the standing "Usual crew: …" line above the phone stream (what survives
  is the rule it carried — a row running the board's usual crew prints no crew line, so any row
  that does is the exception), and the header's "View public page" button, demoted to link weight
  beside Add a departure and Add a booking. The week grid's card titles clamp to two lines rather
  than truncating: the site is the title's second half, so one clipped line hid which boat a cell
  was about.
- **Remove first:** nothing left above the board; the row `⋯` menu is the next candidate.
- **Composition:** a week grid at desktop because the content is a calendar; the phone keeps the
  stream because a seven-column grid has no honest 390px form.

### A past day — `/shop/[shopSlug]/schedule/day/[date]`

**Shipped 2026-10-17, read-only** (issue #2662; [ADR 20261001-logbook](../architecture/decisions/20261001-logbook.md)'s noun navigation, so it sits under Schedule beside the board). "How did Saturday go": that day's departures as the home's evening closed them, the same `getDayCloseout` over the date and the same `ClosingStation`s, with nothing to do on them (no recap editor, no takings, no tomorrow). Today's date goes to the shop home; a day still to come has no page. A head count still open reads open however old the day is: the gaps are read for exactly that day's boats, with no lookback window and no stale gate (`listRollCallGaps` in historical mode, `src/features/day/today/closeout-reader.ts`, `pastDayCloseout`). A station adds what the evening could leave unsaid (`src/features/day/today/past-day-notes.ts`): crew not counted, a count closed on a later day by its date, and a diver once recorded not back after a dive and later found. These lines point at the record; they are not it. **The departure log is the record** of that day, and the roll call behind it. Rehearsals are left out. The first slice only: no door to it yet, no week of days.

### Settings — `/shop/[shopSlug]/settings`

**Harbor, 2026-09-02:** the brand fields end in a preview of the brand as it reads by day and at
night (`BrandPreview`), and the contrast note reports whichever scheme moved the colour.

**Shipped 2026-08-28** (slice 6g) — same ADR and canvas. The phone keeps grouped lists.

- **One idea:** every switch in the shop, findable in one look.
- **The question it arrives with:** "where do I change X?" — answered by the rail: all seven groups
  (Shop, Team, Bookings, Money, Messages, Website, Your data; **amended 2026-10-17, issue #2813**:
  it was twelve, filed by where a row was built. A group is now who the setting is about, and what
  is about the reader (security, calendar feed, email) is **My account** in the identity menu,
  ungated) in the pane's own order, with the group being read named at the top of the column (its label is
  sticky inside the rail's scroll area) and the group holding the current row tinted. Forty rows
  do not fit beside the bar on any viewport at a legible row height, so the rail scrolls in its own
  right; what it must never do is let a reader believe the groups below the first are not there.
- **Controls that dissolved:** the standing caption under every door row — the row's current value
  is the description.
- **Remove first:** the rows ADR 20261001-logbook's cut list names. The three groups this surface
  shipped with ("Your shop" held 27 rows) became ten, each named for what a shop is setting up.
  A destination with a nav section of its own has no door here: Discounts is Money's tab, and dive
  packages sit under it.
- **Composition:** rail and pane, because settings are a directory and a directory reads as a tree,
  not a queue.

### Orders — `/shop/[shopSlug]/orders`

**Built 2026-08-29** — same ADR and canvas.

- **One idea:** the money ledger, day by day.
- **The question it arrives with:** "what came in, and is anything still open?" — answered by day
  subtotals and the rare `Open` badge, without reading fifty identical rows.
- **Controls that dissolved:** the five-control filter card demotes to a toolbar; the date column
  dissolves into the day group header.
- **Remove first:** the second imported-history table — it becomes one disclosure row.
- **Composition:** a grouped ledger because orders share their date, and a shared fact belongs to
  the group (principle 9 applied to a table).

### The counter — the guest list, `/shop/[shopSlug]/trips/[id]`, inside the arrivals window

**Moved again 2026-10-05** ([ADR 20261001-logbook](../architecture/decisions/20261001-logbook.md), decision 3, second amendment): the Check-in tab listed the same divers as the guest list with the same blockers and fixes, so it is gone and arrival is a state of the roster. Inside the arrivals window the guest list draws the count above the roster, a Check in tap on each ready row (Checked in, with the paper pass, once tapped), "Not here?" under a ready row once the boat is due, and two more groups, Checked in and Not here. A blocked row carries no tap; its fixes are the roster row's own. There is no walk-in page or mode (Aaron, 2026-11-05): the guest list's own search offers "Add diver" for someone new, which opens the new-diver form for that boat (`divers?add=1&surface=departure&tripId=`). A name is enough, and email and phone are optional everywhere but the wait list. The form takes the rest of a party, up to eight, in one pass. Seating a diver has two doors, from a departure and from a diver (`SEAT_SURFACES`). Everything below describes the counter's grammar, which the roster now wears.

**Moved 2026-10-03** ([ADR 20261001-logbook](../architecture/decisions/20261001-logbook.md), decision 3): the counter is each departure's own Check-in tab rather than a page of its own. The departure chips and the search left with the page: the boat is the tab's, and "which boat is this diver on?" is answered by the arrival lookup on Today, whose matches open the boat's tab. The walk-in form is the tab's foot (`check-in/walk-in`, no boat picker), and the tab's header carries Print, which opens the trip packet. The "Remove first" line below is history.

**Chosen 2026-09-07, the second look** ([ADR 20260907-in-your-hands](../architecture/decisions/20260907-in-your-hands.md), [canvas](canvases/20260907-in-your-hands/README.md)):
a blocked row whose fix is the release gains *Sign here* as its primary, which locks the desk behind the diver's own waiver page on the shop's device and reopens the counter with the row settled once a staffer signs back in; the signature records the counter, the device, who handed it over and when. H-20260907-where-device-already-knows b decided yes.

**Proposed 2026-09-07** ([ADR 20260907-nothing-from-nowhere](../architecture/decisions/20260907-nothing-from-nowhere.md), [canvas](canvases/20260907-nothing-from-nowhere/README.md)):
the instrument line's figures roll as a check-in lands, the sinking row's neighbours slide into its gap on the same 200ms, and Undo runs both in reverse. The optimistic commit principle 1 grants the counter is what the motion follows.

**Built** — same ADR and canvas, slice 6h, delivered 2026-08-28. Safety-adjacent; gets the
`dive-domain-expert` pass.

- **One idea:** who has walked in, against who should.
- **The question it arrives with:** "how many are still to come?" — answered by the count figure
  before any list.
- **Controls that dissolved:** per-row state text — the tap circle *is* the state; settled rows
  sink into one collapsed group, and since 2026-09-17 they carry no state of their own at all:
  the group header says "Checked in — 5 · all boarded" once for every row under it, each row keeps
  only what singles that person out, and the pass demoted to link weight as the row's one act. A
  blocked row says one thing, and it is the gate.
- **Remove first:** the day's other boats from standing view; one departure is in focus, the rest
  one tap away.
- **Composition:** an instrument over a queue, inheriting the manifest's count-first grammar
  ashore.

### The public schedule — `/s/[shopSlug]`

**Composition, 2026-10-27 (#3140) — rendered review pending**

- **One idea:** choose a departure before reading the shop’s story.
- **The arriving question:** “Which departure fits my day?” is answered by the zoned times,
  grouped month and day choices, and bookable departure rows under the Schedule heading.
- **Controls that dissolved:** the advanced choices share More filters, with their selection summarized when closed. The shop’s trip tags stay visible as one horizontal scrolling row on phones (#4380), preserving the chip scroller’s focus-ring clearance.
- **Remove first:** the repeated large shop-name heading and separate calendar row leave the
  opening, while the authored identity stays below the board and Find my booking stays in chrome.
- **Composition:** date choices lead into departures, then courses and the shop’s story, with
  empty and off-season states retaining their own next action and courses available without boats.

The identity-band compositions below are historical.

**Extended 2026-10-12** (UX review 2026-10-11, items 11 and 12). The board's last month no longer reads as the shop's last month: under it, each open-ended public run says it keeps going in its own cadence words ("Saturday Two-Tank runs every Saturday. Later dates open as the season goes.") and the date request stands open there, its collapsed row under "More ways" standing down. On an empty board, the off-season card can now name a date the shop typed in Settings ("Back on the water", beside Season start); a scheduled departure always outranks it, and it says nothing once the date has passed (`src/features/trips/off-season.ts`).

**Widened 2026-10-03.** From `lg` up the next boat with space (and any other band panel) stands in a 20rem column beside the photograph, as ADR 20260827-clearwater-surface-language decision 8 drew it. Stacked, the photograph, its name band and the card filled the first screen at 1280×900 and the schedule started 1,220px down; now it starts on the first screen. A shop with no panel keeps the full-width photograph, and a phone keeps the stack.

**Cut 2026-10-02** ([ADR 20261001-logbook](../architecture/decisions/20261001-logbook.md), decision 7): the boat that is out left the identity band with follow-the-boat, and the "Yours" group and "Your card clears this" lines left with the diver's shelf. The entries below that describe them are history.

**Proposed 2026-09-18** ([ADR 20260918-nothing-to-explain](../architecture/decisions/20260918-nothing-to-explain.md), [canvas](canvases/20260918-nothing-to-explain/README.md)): Harbor's face on the headings and the shop's colour on the one filled control, over the picked direction's rows: the boat that is out, the next boat with space and Book, the week, the courses — as groups (A), as the page with one floating capsule that books the next boat (B), or with two tiles for spots and the boat that is out (C). Pending H-20260918-three-directions-inset-b, one call: A · Inset, B · Glass or C · Figures. Superseded 2026-09-19.

**Decided 2026-09-19 (H-20260919-physical-thing-diveday-day)** ([ADR 20260919-one-idea](../architecture/decisions/20260919-one-idea.md), [canvas](canvases/20260919-one-idea/README.md)). Three whole products were drawn: Harbor's face and the shop's colour over the idea's own front page — the next boats led by their time under the noon sky and the week as seven days (I), the boat you are about to book with its empty seats visible (II), where we go on the shop's chart (III). **The pick: Tide** — the shop's name and the day over its own sky, the next boats led by their time, the week as seven days with seats left.

**Tidied 2026-09-17** (the "as rendered" sweep, slice F1). Three things, all layout and disclosure — no feature left the page. The identity band's panels — the off-season card, the boat that is out, the next boat with space, the season band — each held `max-w-md` and stacked down the left third of a 1152px page, three unrelated boxes with two-thirds of the width beside them empty; they are one row now (`grid-flow-col` with `auto-cols-fr` at `md` and up, the stack on a phone), which reads at one panel or at four. The lens rail met a diver with ten or eleven controls at rest — seven chips, two selects, one or two checkboxes and a counted sentence — so the four filters moved behind one quiet "Filter" disclosure inside their own `<form>`, open on first paint whenever the URL already carries one of them, and the rail at rest is the shop's own chips. The sentence above the list ("3 departures ask for more than Open Water. They are still bookable: ask the shop.") was deleted: the rows already say "Above your level" and the shorter list is one tap away in the same panel.

**Proposed 2026-09-04** (same ADR and canvas): a live panel when a boat is out, "next with space", and a lens rail of the shop's own words.

**Harbor, 2026-09-02:** every heading the diver meets is in the shop's face — the name in the bar,
the four sections, each boat's name — and the fact beneath each stays in Geist. The hero carries
the shop's about line (`shops.description`); the boats block carries the shop's own sentence per
hull; the courses shelf says how long and when next; the footer names DiveDay once.

**Shipped 2026-08-28** (slice 6i) — same ADR and canvas. Conversion surface; gets the
`conversion-reviewer` pass. **Redrawn as Harbor (ADR 20260901-diveday-reimagined, slice 13c, shipped 2026-09-01):** the same composition in the shop's own brand — its colour, display face, hero
photograph, badge wall, quotes and boats — with DiveDay as a credit line. `/s/[shopSlug]/reviews` restyled with it, and the two public course
routes took the display-scale h1 only.

- **One idea:** this shop is worth your dive day — and the next boat is right there.
- **The question it arrives with:** "is this shop good, and can I get on a boat?" — answered by the
  identity line, the review aggregate, and the next-boat card before any scrolling.
- **Controls that dissolved:** the per-row metadata stack (six lines collapse to one; the trip page
  answers the rest); the month navigator demotes below the hero.
- **Remove first:** the conservation disclaimer card at the top — it becomes one line in the hero.
- **Composition:** a shopfront — identity, then the week as a shelf, then courses and reviews —
  because a diver is choosing a shop before they are choosing a time slot.

### The public trip page — `/s/[shopSlug]/trips/[id]`

**Booking decision, 2026-11-12 (#4385) — rendered review pending:** the arriving question is how many people are joining, when they go and what is due. A bounded people stepper replaces the booking dropdown or segmented choices; the existing itemized money block ends in one live people/date/total line with the amount still at figure size. The submit label names multiple seats, and published cancellation terms and the counter-payment reassurance stay beside it. The form keeps its fields, validation, gear choices and single action. Extra explanatory copy is the first thing to remove.

**Course booking, 2026-11-11 (#4332):** a complete course run presents its authored day plan and an
Enroll action in the existing booking composition. The arriving question is what the student will do
across the course, so the full plan replaces charter dive slots when the meeting count matches. A
partial session never guesses its place in the course outline. No new control is needed beyond the
existing booking form; extra explanatory copy is the first thing to remove.

Before the booking form, **Good to know** shows the course’s included gear, the shop’s packing
list, current rental quotes, the meeting address and configured cancellation terms. It uses
the same packing, quote and arrival rules as the booked diver’s page; unset prices and terms
stay absent. Course inclusions appear here once; the itinerary retains its gear line only when booking facts are absent.

**Meeting address is public before booking (Aaron, 2026-11-11, #4376):** a diver deciding to buy needs to know where they will be, and the place is usually the shop itself. This reverses the 2026-09-01 choice (#1223) to keep the exact label and address for booked divers; `e2e/schedule-trip.spec.ts` pins the public page again. There is no per-trip privacy switch.

**Composition, 2026-10-27 (#3140) — rendered review pending**

- **One idea:** understand the selected day and book in one place.
- **The arriving question:** “What does this day involve, and can I join?” is answered by the
  title, date, price, photo and compact itinerary before the phone’s booking fields.
- **Controls that dissolved:** Book still jumps directly to the form, where published conditions,
  generated eligibility, prices and terms stay beside the decision and all gates remain unchanged.
- **Remove first:** optional wildlife and site prose stay after the form behind their existing
  door, and the total draws a second divider only when itemized amounts precede it.
- **Composition:** desktop keeps the form beside the facts, ordinary phones read the itinerary
  first, embedded success retains its booked-seat and payment/readiness lead, and full-page success
  opens Ready while operator-written descriptions remain separate from generated eligibility.

The earlier terminal-form compositions below are historical.

**Two columns from `lg`, 2026-10-03.** At 1280 the page was a 576px column and the booking form stood about 1,500px down. From `lg` the column widens to `max-w-5xl`: the reading (the day, the pitch, the conditions line, the other boats and the requirement) runs down the left, and the form with the contact line under it takes a 25rem column on the right, level with the title, so the whole form is on the first screen at 1280×900. The left column keeps the 528px it always had, so nothing in it changes width. The source order, a phone and a screen reader still meet the form last (ADR 20260827-the-divers-thread, decision 2). The cancelled landing keeps `max-w-xl`.

**Tidied 2026-09-17** (the "as rendered" sweep, slice F1). "What the crew logged, and when. It says what was seen, not what you will see." closed every "Seen here this month" block, so a two-tank day printed it twice, twelve lines apart. It is the **day's** sentence now — once, under the plan, whenever any site in the day has a month to show. And the embed's booking confirmation stopped offering three link-blue lines at one weight: the readiness page is the button, the way back into the widget is quiet text (and the readiness door demotes to `secondary` when there is a balance to pay, which is then the section's one primary).

**Shipped 2026-09-06** ([ADR 20260906-before-you-ask](../architecture/decisions/20260906-before-you-ask.md), [canvas](canvases/20260906-before-you-ask/README.md)):
reached from the thread's next-dive link, the page arrives knowing her: the verified card, the waiver that still covers this trip, her gear and her emergency contact folded into one panel, each naming the day it was kept, with her name, email and phone prefilled into the fields that are the doors to change them; "Not Yara? Start with a blank form" stands beneath. A cold visitor gets the form that ships, and the page reveals nothing to anyone who did not arrive through the handoff. A matching cold email may receive one link an hour (H-20260906-diveday-fill-already-knows b); nothing on the page says whether it went.

**Proposed 2026-09-04** (same ADR and canvas): bounded to three field-guide tiles and a door above the form (the shipped page is 5,782px at 390 before it), two alternates with reasons, one optional intent question, a kind offer to a diver who has been away.

**Built 2026-08-28** (slice 7b) — ADR
[20260827-the-divers-thread](../architecture/decisions/20260827-the-divers-thread.md) (Accepted),
drawn in [its canvas](canvases/20260827-the-divers-thread/README.md). Conversion surface.

- **One idea:** this boat is worth your Saturday — and here is the one place to say yes.
- **The question it arrives with:** "what will I see, where do I meet, what changed, and can I get
  on?" — answered by the pitch, arrival card, change ledger and scarcity word before any booking
  work.
- **Controls that dissolved:** the boxed requirement note (one sentence), the boxed gear fieldsets
  (hairline steps of one sheet), the five-piece money story (one block), and the sticky pill's
  duplicate seat count (verb only); saving the arrival card is an opt-in link on the card itself.
- **Removed:** the packing section, which is preparation rather than pitch and moved to the thread
  in 7b; and the swipeable briefing deck, deleted outright in 7c. The 2026-08-28 diver-views review
  put the deck's *pictures* back without the deck: "Look for" shows each species' bundled photo
  beside its name — a beat, not a gallery. The diver-moments strip that sat beside it was removed
  with its reader (issue #2330): nothing but the demo seed ever wrote one.
- **Composition:** sell then close — the form is the page's terminal word, so the primary is where
  a decided diver already is; the arrival card follows the hero and the change ledger follows the
  conditions reading so practical wayfinding never competes with the pitch.

### The public course page — `/s/[shopSlug]/courses/[slug]`

**Composition, 2026-10-27 (#3140) — rendered review pending**

- **One idea:** decide whether this course and its next date fit the diver.
- **The arriving question:** “What will I learn, who can enroll, what does it cost, and when can I
  start?” is answered together by the title, summary, price, duration, admission and next date.
- **Controls that dissolved:** the alternate-date enquiry is a closed Ask for another date row
  beside Upcoming dates, with its existing fields, validation, contact links and fragment retained.
- **Remove first:** the enlarged photograph no longer precedes every fact, but remains beside the
  opening on desktop and as a shallow image after those facts on phones.
- **Composition:** the opening leads into the existing course plan, inclusions, upcoming dates and
  FAQs, choosing a genuinely bookable next date when one exists and retaining full-date and
  wait-list-disabled outcomes without letting operator prerequisite prose replace admission facts.

### The product page — `/product`

**Product proof, 2026-11-11 (#4320).** One Today screen now sits beside the hero on desktop
and follows its existing demo and setup doors on a phone. The directory still answers which job
DiveDay handles; the preview gives the buyer a concrete starting point before that list. It reuses
the homepage’s current readiness preview and accessible description, with no added control or claim.
This supersedes the earlier no-screen choice below. Remove a second screen or repeated feature
list first; the existing directory remains the complete catalogue.

The homepage booking preview and website preview include the demo shop’s bundled Molasses Reef
cover. The real reef photo is part of the sample storefront, separate from the approved editorial
illustrations. It adds no customer endorsement or evidence, and the original artwork stays intact.

**Composition, 2026-10-26 (#3069).** The twelve-feature catalogue lives here, reached by the
homepage’s quiet full-list door. The existing hero starts sooner; no new hero scene is added.
The homepage retains all five essential journey scenes, including dock check-in, with compact
migration reassurance and plan-driven price/demo actions. Mobile marketing navigation is one row
with secondary destinations in Menu. Switching references disclose detail beneath the decision,
with direct fragment links and the complete import truth retained.


**The hub, 2026-10-05** (H-20261005-public-pages-sell) — conversion surface, governed by
[marketing.md](../product/marketing.md)'s claims and control budget. Supersedes the tour described
under it, which is kept as the record.

- **One idea:** every job DiveDay does for a shop, by name, one tap from the page that shows it.
- **The question it arrives with:** "does it do the thing I need, and where do I see it?" Answered
  by the directory under the hero (`FeatureDirectory`, its three parts of a shop's year as the
  page's `h2`s): every feature page, its one sentence, the whole row the link. The buyer who checks
  line by line opens a row, which holds that page's whole checklist, counted; the groups no page
  owns close the list, and what DiveDay does not do comes after it.
- **Controls that dissolved:** the sticky chapter strip and the four chapter doors. The tour they
  served is twelve feature pages now, each with its own door. The full list's door went in review
  the same day, when the list folded into the directory: on a page this short it stood one screen
  above the close's pair. The hub keeps the pair in its hero and the close.
- **Remove first:** any screen on the hub itself. A drawing here would be a thirteenth, partial
  feature page. Then a second list: the twelve names were listed twice, as the directory and as
  the spec sheet's first twelve rows, until review folded one into the other.
- **Composition:** hero (eyebrow, title, lede, pair, demo note, price line), left-aligned on the
  list's column with no rule under it; the list (each phase's pages, every row with its checklist
  closed under it, then "Also in the plan" and the sentence that counts every line); the honest no
  and the export line; the close. It is short on purpose: 2,769px at 1280, from the tour's 7,093
  and the first hub's 3,817.

**Reviewed 2026-08-31** (the tour, superseded 2026-10-05) — conversion surface, governed by
[marketing.md](../product/marketing.md)'s claims and control budget.

- **One idea:** the whole dive day can run from one shared record, and a shop can try it before it
  makes a buying decision.
- **The question it arrives with:** "will this cover the day, what does it cost, and can I see it?"
  — answered by the capability proof, a sourced price line in the first screen, and the demo door.
- **Controls that dissolved:** a second hero action for price; cost is a quiet sentence under the
  existing demo note, leaving the demo as the one action.
- **Remove first:** any repeated price story above the capability proof; the source-backed hero
  sentence answers the comparison question without competing with the page's argument.
- **Composition:** claim, price, proof, then door — not a sales dashboard. The page earns a first trip
  by showing a shop's day, then gives the interested visitor one place to continue. The reference
  index that follows the argument is closed at rest (2026-09-17): a hairline row per group, each a
  `<details>` naming its group and counting its lines, so the page ends where its argument does
  instead of running on through every bullet.

**Annotated, 2026-09-24** (H-20260903-voice-public-pages-speak, [brand.md](brand.md) "The two registers of the public pages"):
each chapter is now the screen with the builder's notes under it, a numbered `MarginNotes` list
of things visible in the mockup (Today's readiness bar and its Needs you rows, the saved roll
call's “Saved” time and its counts, the recap's dive-log entry), each note giving a reason or a limit
and none an evaluation. The descriptive paragraphs the notes replaced are gone, not moved; the
existing four demo doors stay, one per chapter, and the index and the honest-no are unchanged.

**Redrawn, 2026-10-03**, after the Logbook redesign (ADR 20261001-logbook) changed the screens the
mockups mirror: the readiness card became Today (a departure card, then two Needs you rows), the
roll call became the saved offline copy in Boat mode (Divers, Boarded, Awaiting, and “Mark boarded”
beside “Mark not boarded”), the prep list became the trip's Gear page, and the night-before brief
became the diver's trip page (the dock call line, then Done and Your turn). The notes were re-read
against each redraw.

### A feature page — `/product/[feature]`

**Reviewed 2026-10-05** — conversion surface, one template for twelve pages (H-20261005-public-pages-sell), governed by
[marketing.md](../product/marketing.md)'s claims and control budget; the registry is
`src/lib/public-site/feature-pages.ts`.

- **One idea:** this one job, done in DiveDay, shown on the screen that does it, with nothing about
  it left to ask a salesperson.
- **The question it arrives with:** "does it do this the way my shop does, what doesn't it do, and
  can I see it?" Answered by the outcome heading beside its screen, the feature's whole checklist
  ending in the two things it does not do, with the price and the way out beside it, three
  questions shops ask, and a demo door that opens on that screen.
- **Controls that dissolved:** the per-screen role door. The hero's own "Try the live demo" carries
  the role and the landing, so the page has the shared pair at the top and at the close and
  nothing else at primary weight; the related pages are links.
- **Remove first:** an FAQ answer that repeats a limit, and any sentence about how the feature
  should feel. The limits are two flat sentences, not a paragraph of reassurance.
- **Composition:** the hero (breadcrumb, outcome heading, a one-sentence lede, the pair, the demo
  note naming where it opens, and the price line) beside the screen and its three notes; how it
  works in three steps, numbered as the notes are; what's in it as a checklist whose last rows are
  what it doesn't do, with the price and the Data export button beside it; questions shops ask, on
  the same two columns and heading size; a closing band with the pair and the price line; then
  three related pages and every feature. The hero's tracks are `minmax(0, …)`, so a drawing that
  will not wrap cannot widen the page (design review, 2026-10-05).

### The pricing page — `/pricing`

**Reviewed 2026-09-24** — conversion surface, governed by
[marketing.md](../product/marketing.md)'s claims and control budget; the H-20260903-voice-public-pages-speak voice pass.

- **One idea:** what a shop pays, line by line, with nothing behind a click.
- **The question it arrives with:** "how much, what's not in that number, and what does it cost
  to leave?" — answered by the price line, the ledger under it, and the export terms.
- **Controls that dissolved:** none; the budget holds. The ledger is a `<dl>`, not a row of
  cards.
- **Remove first:** any sentence about how the price should feel; the ledger states it.
- **Composition:** the price as an invoice — seven labelled lines (setup, logins, tiers, cut,
  cards, contract, leaving) beside four notes from the person who set them — then the fee
  comparison, the exit terms and the FAQ. The notes are the builder's-note register: each names one
  line of the invoice and says why it is what it is.

**Updated 2026-11-11 (#4314):** the configured fee uses the same sentence across public pages.
Three illustrative USD months follow the invoice, before the competitor comparison, so an owner
can see the fee at no receipts and two receipt amounts without doing the multiplication. A compact
ledger keeps the received amount and calculated fee together; three separate cards were rejected
because the rows are a comparison, not three offers. The examples use the configured billing
calculation and label credits, Stripe fees and excluded pass-through amounts explicitly. The FAQ
now answers account, printed-manifest, device and billing-currency questions. No new control or
CTA is added. Remove a repeated explanation before adding another example.

### The thread — `/ready/[token]` (and every state after booking)

**Course prep and an unknown card number, 2026-11-11 (#4332, #4335):** the same next-step spine
answers what to do before arrival. Course students see all dated meetings and the authored course
plan, with a start-time line that assumes no boat or dock. A certified diver can choose “I’ll show
my card at check-in” inside the certification step; that answer waits with the shop, retains
optional number entry, and asks them to bring the card. The existing disclosure owns the action, so
no extra panel or explanatory banner competes with it. Boarding still needs verified evidence.

**Shipped dark 2026-11-10** ([ADR 20260907-nothing-from-nowhere](../architecture/decisions/20260907-nothing-from-nowhere.md), slice 18f, [spec](canvases/20260907-nothing-from-nowhere/SPEC.md)):
one line beside Add to calendar, *Add to Wallet*, on every state after booking; the pass wears the shop's brand, carries the top card's facts, the diver's name and the crew-set stage, surfaces on the lock screen from the dock call, and updates when the plan moves. Never the thread's URL, a barcode, a price or a medical fact. Rendered only when a platform is configured and the shop offers Wallet passes; otherwise the thread stays unchanged. The saved arrival card remains available.

**Proposed 2026-09-04** (same ADR and canvas): one step, "Anything changed?", over the facts the shop kept; provenance on the arrival card; the boat's-back line on the day; the recap becomes a postcard with its number, an image to keep, a private pulse and the next dive with its reason.

**Built 2026-08-29** (slices 7c and 7d) — same ADR and canvas. Extends ADR
20260820-one-page-after-booking.

- **One idea:** the one link that answers "am I ready, and what's next?" for this trip — before,
  during, and after.
- **The question it arrives with:** "what do I still have to do, where do I go, and who has my
  hand-off?" — answered by one figure and the named next step first, then the shared arrival card,
  change ledger, party status and one small help request; an available date request and the
  organizer's held-seat summary sit beside the booked departure without implying a confirmed move.
- **Controls that dissolved:** the receipt panel, the emails line and the per-row Done chips (the
  steps' settled lines say it once); the four inline forms at rest (one open step at a time); help
  is a controlled choice, never a free-text support inbox; the trailing "Your dive shop" card
  (2026-09-17), whose address, phone, email and map link the arrival card two screens above had
  already given — the embedded map moved into "Where to go", where the shop's own arrival photo
  outranks it, and the shop's first-visit welcome moved to the top of the thread, since a greeting
  that arrives below the button releasing your seat is not greeting anybody.
- **Remove first:** nothing after the fold — the after-state already absorbed the recap page.
- **Composition:** a step spine, because getting ready is a sequence, followed by the reusable
  arrival/change reading and the party hand-off; the same spine grammar the staff home speaks makes
  the product one product.

**Amended 2026-11-08 (#1213, #1199):** the returned state shows measured conservation facts
below the log entry, attributed to the shop, only when that shop uses the feature. The arriving
question is "what happened on our dive?"; a quiet factual line answers it without another card or
action. Remove the collection note first if the measurement and location already tell the story.
The review textarea qualifies public use directly below the field in small supporting copy;
there is no extra permission control or separate explanation panel competing with the review.
Phone and desktop filled-state captures preserve one obvious submission action in that section.

### The waiver — `/waivers/[token]`

**Built 2026-08-29** — same ADR and canvas. Legal surface: wording and presentation floor are
H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit's.

- **One idea:** two minutes of paperwork, paced so it feels like two minutes.
- **The question it arrives with:** "how much is left?" — answered by the step rail's count.
- **Controls that dissolved:** the second submit's button chrome (save-later is a link beside the
  expiry line); three bespoke banners (one notice grammar).
- **Remove first:** nothing — the release must stay fully presented.
- **Composition:** three steps under a quiet rail; the sign card is the page's one worked-in card.
  Each medical question is a bordered `<fieldset>` whose `<legend>` **floats** (2026-09-17), so the
  question flows inside the box instead of straddling the top border a browser draws its rendered
  legend in — eleven questions cut through their own boxes, which on a legal surface reads as a
  rendering fault. Presentation only: the semantics that name each radio group, and every word of
  the release and the questionnaire, are untouched (H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit).

**Two doors, one form (issue #2743, 2026-11-03).** A diver signing their own seat signs here as the
thread's Sign step, at `/ready/[token]/waiver`, on the readiness link they already hold: no waiver
link is handed over and no cookie carries them back. The words, rail and signature card are one
render function (`waiverSigningForm`) both doors call. The waiver link stays the door for what a
booking thread cannot hold: a release with no seat (counter registration, the diver record's send)
and a counter tablet. Staff "Send waiver" for a seat sends the holder this thread link and never
shows one to copy, and a parent signs a child's seat from their party panel on their own link, at
`/ready/[token]/party/[seatId]/waiver` (ADR 20261105).
In the thread the expiry line is gone (the Sign step reopens the release) and a "Back to your trip
prep" link closes the page; a referred signer lands on the receipt, whose doctor's page is
`/ready/[token]/waiver/doctor`, and the Sign step offers "What your doctor needs" until a physician
answers.

### The signed receipt — `/waivers/[token]`, completed

- **One idea:** my release is saved, with any remaining medical step stated plainly.
- **The question it arrives with:** "what happens next?" is answered by the actual review,
  referral, form-sent, declined or completed state before optional trip preparation.
- **Controls that dissolved:** the doctor door appears only for an actual referral with an
  authorized path, while a sent form becomes a receipt rather than another request to upload.
- **Remove first:** no signature, physician-evaluation or non-clearance meaning should be removed.
- **Composition:** an outcome followed by its necessary action keeps signing separate from
  medical clearance and from boarding readiness.

### The doctor's page — `/waivers/[token]/doctor`

- **One idea:** take the official medical form to my doctor, then return the signed form.
- **The question it arrives with:** "which form does my doctor need?" is answered by the original
  three-page questionnaire as the first action, before the application's print control.
- **Controls that dissolved:** none, because opening the original, printing instructions,
  unlocking private answers and returning the signed form serve distinct steps.
- **Remove first:** no medical instruction or privacy gate; the contact fallback remains useful
  when the diver cannot upload a file.
- **Composition:** official form, protected answers and signed-form return form a reading order
  that stays truthful before and after DOB unlock.

### Counter self-registration — `/s/[shopSlug]/register`

- **One idea:** give the shop my diver details once.
- **The question it arrives with:** "what does the shop need from me?" is answered by identity,
  contact, certification and rental-size groups in that order.
- **Controls that dissolved:** certification level and optional number appear only when the
  selected agency makes them relevant.
- **Remove first:** decorative panels, rather than the form's labels, consent or refusal feedback.
- **Composition:** one unboxed form uses the same group order on phone and desktop, retaining
  entered details after a refused submission without presenting self-declared cards as verified.

### The gear register — `/shop/[shopSlug]/gear`

**Built 2026-08-29** — ADR
[20260827-the-shops-shelves](../architecture/decisions/20260827-the-shops-shelves.md) (Accepted),
drawn in [its canvas](canvases/20260827-the-shops-shelves/README.md).

- **One idea:** where every unit is, said once.
- **Its place in time is the day** (2026-09-20, #1937). It read as a place with no hour until then,
  which put it behind the shop's own name in the bar and behind no door at all on the page: Settings
  has a row for every other `shop` destination and never had one for the fleet. Packing, handing
  over and chasing returns is a morning's work, so the bar lights Today here and on a unit's own
  page.
- **The question it arrives with:** "what's out, and what's coming back?" — answered by the Out
  and Due back groups before any scrolling.
- **Controls that dissolved:** the three stat tiles and the Returns panel (the groups are the
  state); per-row acts ride the rows; and, 2026-09-17, the header's "Add gear" button — the
  register ends in the "Add a unit" band the way the trip roster ends in "Add a diver", and a
  header door onto the same disclosure only scrolled the reader back down to it.
- **Remove first:** the service sentence on healthy units — it already renders only when it has
  something to say.
- **Composition:** one grouped ledger because reservation state is the register's whole subject,
  and three renderings of it were two too many.

**Amended 2026-10-26** (staff polish #3071). A unit's due fact sits beside its identity; a unit
without notes offers Add a note without an empty Notes card. Work-order rows lead with the
promise and technician before the complaint. A ticket keeps its ordinary next move visible and
puts alternate moves behind Other moves. A collected ticket reads its job as facts, with Edit
job and Record payment as separate disclosures; pickup remains independent of payment. Parts
and labor opens on demand, keeps a refused attempt through its redirect, answers beside the
invalid field, and returns focus to the updated total after success.

### Staffing — `/shop/[shopSlug]/staffing`

**Built 2026-08-29** — same ADR and canvas.

- **One idea:** the week's crew, and the one hole in it.
- **The question it arrives with:** "is every boat covered?" — answered by the Needs-crew row's
  day cells, which render nothing when the answer is yes.
- **Controls that dissolved:** the two standing add-forms (doors now); the inline credential
  badge stack (one renewal word); and, 2026-09-17, the standing "Name divers see" form — a
  summary-first row stating the answer ("Shown as Dana" / "Not shown") that opens the form on a
  tap. A gap cell carries one act, chosen by the reader: "Assign ›" for somebody who can crew the
  boat, "Ask for this one" for somebody who can only ask.
- **Remove first:** nothing — the week grid is already the minimum that shows coverage. The
  Credentials group no longer renders a heading over an orphan door: with nothing on file the door
  is the group and names itself.
- **Composition:** people × days on desktop. Below `lg`, each day groups a departure and its crew
  once per trip and session window, followed by a quiet Shifts and days off group when needed.
  Each person's clash and away facts remain attached to that person; a gap keeps its existing
  assignment or request action (H-20260825-staff-credentials-renewal-clock keeps credentials inform-only). Critical names, times,
  departure titles and status words use body-size type at both widths.

### Reports — `/shop/[shopSlug]/reports`

**Built 2026-08-29** — same ADR and canvas.

- **One idea:** how the month is going, in five figures and the boats behind them.
- **The question it arrives with:** "how are we doing, and what needs chasing?" — the figures
  answer the first; the amber waiver remainders answer the second.
- **Controls that dissolved:** six bordered tiles (figures over hairlines); the CSV link joins
  one quiet line with tax.
- **Remove first:** the second imported-history apparatus, already folded by the orders ledger's
  precedent.
- **Composition:** figures then a ledger — the shape it always had, with the chrome removed.

**Updated 2026-11-11** — Month and Year retain the whole selected calendar, including days
before the first recorded activity. Empty context does not enter activity-window averages.
The occupancy legend names its scale explicitly; mobile month chips leave room for keyboard focus.

### Inbox planning — `/shop/[shopSlug]/inbox` and `/requests`

- **One idea:** understand the request, then choose the next human action.
- A response draft answers the selected message, stays editable and never sends itself. Email
  replies quote the original message. Booking extraction remains a separate capability.
- Date groups compare stated party sizes and interests with existing departures, open seats and
  recorded crew/time-away facts. They do not promise suitability or staffing. Shared guidance is
  stated once; each departure retains its own warning and the dated crew-schedule door.
- Date requests and Reviews retain the Messages page width; Discounts retains Money's width.

### The diver record — `/shop/[shopSlug]/divers/[personId]`

**Declined 2026-09-07, the second look** ([ADR 20260907-in-your-hands](../architecture/decisions/20260907-in-your-hands.md), [canvas](canvases/20260907-in-your-hands/README.md)):
the card reader is not built and no photo capture is added; the certification form ships as it is, and a card carries no photograph (ADR 20260811-retire-the-digital-card). The canvas's premise that one already did was wrong.

**Answered 2026-08-27, shipped** — ADR
[20260827-people-not-lists](../architecture/decisions/20260827-people-not-lists.md), drawn in
[its canvas](canvases/20260827-people-not-lists/README.md), built as slice 8b. This entry replaces
the "unanswered, and known to be" record that stood here since issue #780. Two rules are pinned in
code: the status section renders nothing when `buildDiverStatus` is empty
(`src/features/people/diver-status.test.ts`, `_components/DiverStatusLedger.test.tsx`), and exactly one
primary-weight control lives on the page (`_lib/record-primaries.test.ts`).

- **One idea:** this diver, ready or not — and the one fix if not.
- **The question it arrives with:** "can they dive with us, and is anything in the way?" — answered
  by the file under the masthead, where each gap is said once by its own row (warning ink, or
  danger with the departure it blocks), and by the status ledger for what no row can hold (money, a
  seat to change), which renders *nothing* otherwise (ADR 20260827-people-not-lists, amendment
  2026-10-05).
- **Controls that dissolved:** the jump nav (the page got short), the stat tiles (each figure lives
  in its group), the twin certification sections (one group, one add flow), the three lists of the
  same bookings (one story), the refund button (money out is the Orders ledger's act) and the
  Connect-payments CTA, leaving Book as the one primary.
- **Remove first:** the merge panel's standing card — it earns its place only while candidates
  exist, and the redesign keeps it conditional.
- **Composition:** status, story, file — a person is a readiness question, a history, and a set of
  facts, in that order; ten co-equal sections answered no question first. Their own gear and any
  open service order stay together in the file; shop rentals remain under Gear and sizes.

**Amended 2026-09-17, the file is one door grammar.** The 8b build shipped two: "legacy" groups
(certification records, waiver, gear and sizes, diver notes, conversation) hid their summary above
`sm` and rendered open as `InsetGroup` cards under a second, uppercase copy of their own label,
while the newer groups (dive support) stayed doors at every width. Down one page they
interleaved — an open bordered card, a closed row, another open card — and the phone, which had
only ever had the doors, was the cleaner page. Every group is now a door at every width, its row
label is its `<h2>` and its fragment target, and its summary is its one **useful** fact rather than
a queue state: the levels on file rather than "None waiting", the release's standing **and its
date**, "{n} notes", "{n} unanswered". A group opens itself only for work the staffer came for — a
notice aimed at it, an unanswered message, a held medical review, a standing can't-fill flag, notes
somebody wrote. The activity trail joined the same grammar; it was the last `LedgerGroup` on the
page. Pinned by `page.composition.test.ts` (no second heading inside a group, no group that opens
itself at a breakpoint) and `_components/DiverFileGroupDisclosure.test.tsx`.

Two controls went quiet with it: the certification row's `Delete`, a bordered `danger` button
standing on every row of a safety-critical group, is `danger-ghost`; and "Can't fill one of these
sizes?" — a heading, a two-line caption, an input and a button under the gear facts on every diver
who rents anything — is one link-weight door, its caption deleted (it described what the flag does
to the packing list, which is the mechanism, not the outcome).

### The doors — `/sign-in`, `/onboard`, and the token family

**Pending sign-in, 2026-10-26:** a correct password opens a code-only second step for enrolled staff. The form arrives as complete HTML so native no-JavaScript submission works; only `/sign-in` waits for its locale/cookie/challenge lookup. One Verify action, an inline settled refusal, and Back; a retry hides the previous refusal while pending (ADR [20261026-pending-sign-in-challenge](../architecture/decisions/20261026-pending-sign-in-challenge.md)).

**Chosen 2026-09-07, the second look** ([ADR 20260907-in-your-hands](../architecture/decisions/20260907-in-your-hands.md), [canvas](canvases/20260907-in-your-hands/README.md)):
staff may use a device-verified passkey, including for step-up. **Mechanism reconciled 2026-11-10 (#4232):** capability cannot reveal whether this account owns a passkey, so the password stays the one primary and a secure capable browser gets a passkey text action. No ambient account inventory is inferred. The security page lists named keys and last use; an existing factor or current password unlocks protected factor changes for five minutes, registration asks the device, Delete remains explicit, and sign-out keeps its two taps. Enabled two-factor and the final confirmation of a consequential action stay separate.

**Security page, observed 2026-11-10 (#4232):** its one idea is the reader's own ways in and ways
out, not shop permissions. It answers “which key did I save, and can I change it?” with a named
in-place field, last use in the shop's zone, and an explicit Delete confirmation. Registration
and factor proof stay device actions; no extra edit page or primary toolbar was added. Protected
factor changes put the short verification choice before the locked controls; its five-minute
status replaces that choice after proof. An operational step-up instead shows its one challenge
first and suppresses the management challenge, so two identical Verify choices do not compete.
Light phone and desktop captures cover empty, saved/locked, Delete confirmation and operational
challenge states. Their shared fields align and wrap without clipping. The sign-in capture keeps
one password primary and a passkey text action; recovery remains visible. No celebration is
attached to changing a security setting.

**Built 2026-08-29** — ADR
[20260827-first-light](../architecture/decisions/20260827-first-light.md) (Accepted), drawn in
[its canvas](canvases/20260827-first-light/README.md). One entry for the family
(`/forgot-password`, `/reset-password`, `/verify`, `/invite`, `/unsubscribe` — and `/claim`,
which leaves for the thread), because they are one surface: `EntryShell` is the page.

- **One idea:** one column, one act — a door asks for exactly one thing and gets out of the way.
- **The question it arrives with:** "am I in the right place, and what do I type?" — answered by
  the wordmark (whose house this is) and a single h1 naming the act.
- **Controls that dissolved:** onboard's h2 section rules (group labels), three of its four
  reassurance sentences, claim's hand-rolled header and panel (ThreadShell), the emoji glyphs
  (a closed drawn set).
- **Remove first:** nothing standing — the family was already lean; the discipline is refusing
  additions (a door never grows a second primary or a marketing aside).
- **Composition:** wordmark, h1, one form or one sentence, one primary, quiet footer — and two
  dead-link tiers: account tokens never name a shop, booking tokens always offer the shop's hand.

### The email-link page — `/hello`

**Built 2026-11-25** for the cold email's link (the outreach review's build 1). Not in the nav,
the footer or the sitemap, and `noindex`, so a visit is a tap on the email.

- **One idea:** try DiveDay on one Saturday boat, set up by Aaron from the shop's passenger list,
  with the shop's booking tool left where it is.
- **The one ask:** reply to the email. The 20-minute call is second and the demo third, and only
  the signed close offers the demo (`ReplyFirstCtas`), because the email's own ask was a reply and
  a demo-first pair asked more than it did.
- **The question it arrives with:** "what would I have to do, and what does it cost me?" The hero
  answers both: the offer, and the price line (from the pricing configuration) under its doors.
  Three numbered steps repeat the offer in order, saying names and email addresses are enough.
- **Header:** the wordmark alone (`src/app/(letter)/layout.tsx`), with no menu and no demo
  button, so the reply is the first door on the page (Aaron, 2026-11-26).
- **Composition:** a letter column on the shell's left edge (the note line, the offer as the
  heading, the two doors, the founder's address in plain text, the price), the two drawn screens no
  booking tool has side by side with one note each (who is ready to board and what is missing, the
  head count after a dive), the steps on the surface fill, then the signed close.
  It speaks as Aaron in the first person, since the email is his.

### The homepage — `/`

**Reviewed 2026-08-27** — the conversion pass in
[marketing-review-20260827.md](../product/archive/marketing-review-20260827.md) (open; slices in roadmap
section 12). The 2026-08-13 composition stands; the findings move copy, not bands.

- **One idea:** the whole dive day runs from one calm place — and you can walk it right now for
  free.
- **The question it arrives with:** "what's the catch — cost, time, and can I get out?" — the
  exit is answered by the diptych; the review moves cost into the hero and answers time in the
  records band.
- **Controls that dissolved:** the nine-choice hero (2026-08-13, down to one primary + one
  secondary, test-pinned); the mid-page demo door; the stacked switching links.
- **Remove first:** the moments band's abstraction sentence — its concrete twin does the work.
- **Composition:** a day told in order — hero, shared-day statement, moments (which the review
  extends to the evening), breadth as four numbered assertions, the mirrored records diptych,
  one merged close.

**The hero became the visitor's, 2026-09-10** — ADR
[20260908-one-hand](../architecture/decisions/20260908-one-hand.md) decision 6, possibility Y,
drawn on that canvas's `TryItWithYourBoats.dc.html`.

- **One idea:** the demo is you — a page that draws the visitor's own shop, in the visitor's own
  colour, from three words.
- **The question it arrives with:** "yes, but what does it look like with *my* boats?" — the one
  question a screenshot of somebody else's shop cannot answer, and the one a shop owner asks first.
- **What it never does:** look anything up. No website, no listing, no logo, no stored keystroke.
  The hero says both halves on its face — "Drawn from what you typed" over the drawing, "Nothing is
  saved until you open it" under the door — and that is what keeps a page arguing from a visitor's
  own name inside the claims policy.
- **Controls that dissolved:** none, and that is the constraint the composition was built inside.
  The three fields sit under the two doors, "Draw my day" is inert until there is something to
  draw, and the demo still leads at first paint.
- **Composition, drawn:** their chrome, the day as a line with their boat on it, the app's own
  greeting, one sentence naming the time and its zone, a live countdown, three rows that are one
  door, the primary that opens it.

**The band under the hero became four annotated screens, 2026-09-24** (H-20260903-voice-public-pages-speak,
[brand.md](brand.md) "The two registers of the public pages").

- **One idea:** the page is the product's own screens, in the order a day runs them, with notes
  from the person who built them; the copy is the note, not a description of the screen.
- **The question it arrives with:** "what does it actually look like when the day is running?"
  — answered by the diver's booking page, Today at the desk, the captain's roll call and
  the diver's recap, each with three or four notes naming one visible thing and its reason or
  limit.
- **What it never does:** evaluate. No note says a screen is fast, calm or simple; a note says
  what is on it and why, and what is deliberately not on it.
- **Controls that dissolved:** none added at primary weight. Each screen ends in one link-weight
  door into the demo as that role (`ScreenDoor`, tagged per screen), so the band's primary count
  stays at zero and the hero pair is still the page's one ask.
- **Composition:** hero, four screens with notes, the breadth band as four groups, the records
  band, the terms-style close.

**The page follows one booking, 2026-10-05** (H-20261005-public-pages-sell, [brand.md](brand.md) "The voice on the public
pages", amended): the sale goes back in front of the notes.

- **One idea:** one booking, from the shop's website to the boat and home again, with every job
  DiveDay does along the way one tap from the page that shows it.
- **The question it arrives with:** "what is this, and will it do my shop's day?" The title says
  what the shop gets, the lede names the jobs and says it is one app for a dive shop, and the five
  steps answer the doubts in the order they arrive: will divers book, does the paperwork come back,
  who catches the diver who isn't cleared, does the roll call hold at sea, what does the diver take
  home. A sixth, the counter, was cut in review: its screen read as the morning check's twin.
- **Controls that dissolved:** the three per-screen `ScreenDoor`s. Each step ends in a link naming
  its feature page, and that page's hero door opens the demo on the same screen as the role that
  uses it; the page's demo doors are the hero's and the close's, nothing between.
- **Remove first:** a third note on a step. Two notes are the step's proof; the rest is on its
  page.
- **Composition:** hero (the captain's phone beside the claim), five alternating step rows
  (marker, title, two notes, the link to the feature page, the screen; on a phone the screen sits
  between the title and the notes, so each note lands under what it points at), the directory of
  every feature page in three columns on the surface band, the records diptych, the close.


## Small collection editors: Boats, emergency reference, trip tags, packages and checklist

The one idea is to read the saved collection first and open a form only for the record being
changed. A reader asking what is configured sees names, capacities, emergency numbers, package
terms and checklist order without opening an editor. The row's summary carries its edit action,
and one final disclosure adds a record, removing the repeated standing Save controls. The second
border around each record disappears before useful facts or consequences do. The open ledger
serves short action rows, while the inset disclosure group serves records with forms; the
[source audit](collection-pattern-audit.md) records the workflow-specific differences retained.

## Visual consistency audit, 2026-10-21

The one idea is to make equivalent facts and controls read as the same product across the
[audited surfaces](visual-pattern-audit.md), preserving each surface's existing purpose.
Arriving readers see what, when and how much before booking, clearance and contact facts on
staff records, the fields needed to create a record, and configuration beside its object.
No new control is introduced; compact disclosures reveal occasional work on intent, while
separate compact action rows and safety badges keep their established roles and the catch-up
dismissal keeps a quiet, centred target.
The redundant settings frame and empty header action wrappers disappear before useful content
or consequences do.
The existing public booking compositions, staff ledgers and configuration groups serve their
content, with readable trip titles and complete explanatory sentences preserving those shapes.

### Dive-site library and catalog maps — `/shop/[shopSlug]/dive-sites`

- **One idea:** find a dive site in its geographic context, then open its briefing.
- **The question it arrives with:** “where is this site relative to our dive center, and what kind
  of dive is it?” The independent dive-center marker anchors the map, while site previews show
  depth and difficulty rather than repeating a vague location.
- **Controls that dissolved:** catalog rows open their preview; importing belongs in that preview,
  and the dive-center marker reveals its name on hover or focus without a redundant popup.
- **Remove first:** repeated location captions and list import buttons; retain the site’s useful
  facts, its one Open site action, and an accurately centered popup close target.
- **Composition:** the map above a paged ledger, with clusters fitting their sites into the view,
  the dive center above site labels, and the map camera preserved when returning from a briefing
  through either browser Back or the page’s own return link.

### Visual consistency continuation — saved arrivals, dock riders and credentials

Saved arrival actions keep the full identifying name above the action/status words, preserving the
counter’s arrival queue and its distinction from boarding. Dock rider date of birth and participant
choice each occupy a full form row. Compact disclosures keep the desktop label in its own content
track and let the value wrap; phones retain the value below its label. Booking status leads use
heading punctuation, inline validation uses sentence punctuation, and boat-work fragments stay bare
while complete emergency-contact and nitrox statements retain their full stops.

The authored phone/desktop captures cover the settled offline arrival, the open dock rider editor
and the long credential summary. These recovered changes still require hosted screenshot review;
source and component checks do not establish their rendered geometry.


### Settings utility pages — task before reference

**Chosen 2026-10-26**, issue #3070. The one idea is that each utility opens on its task or
confirmed result: import, download, delivery, preference, subscription, history, or support.
The arriving questions are “what can I do now?” and “what actually happened?”, answered next to
that task without treating an ordinary second-factor challenge as a failure. We considered
shortening the existing card stacks and instead chose rows for ledgers/scopes plus native
disclosures for complete import/export references, destination editing and raw diagnostic reports.
The controls that dissolved are email's separate On badge and toggle button, repeated calendar
empty-state prose, nine competing embed choices and the extra closed-onboarding landing step.
The removal boundary is the precise information that changes a decision: import provenance,
export caveats, subscription lag and link secrecy, backup failure/delivery time, agency-specific
sample outcomes and actual authorization/refusal states all remain. Generic sign-in/recovery use
EntryShell with a home-linked wordmark and quiet escape/legal links; active authorized onboarding
and token routes keep their existing flows. Device-grouped sessions remain unchanged pending
fresh runtime verification rather than being restyled from a historical screenshot suggestion.

## Operator shop directory and email sign-in

The operator directory's one idea is to find a shop by its name or slug and act on that row.
The operator arrives asking which demo to share, how long access lasts, and which shop a link
opens; bounded search, a 24-hour action and a result labelled with the selected shop answer those
questions in place. We considered a separate global recovery panel, then chose an inline result
that receives focus so a successful generation remains visible even in a fifty-row list.
At phone width names and slugs stack, long links wrap, and the public sample-login action stays
secondary to generating a link. Ordinary account email sign-in keeps EntryShell, one primary
action per step, and a 44px alternative alongside password recovery; the request and confirmation
screens and operator result were inspected at phone and desktop widths.


## Group hold payment ledger

The one idea is who has paid and which seats still need payment. The organizer arrives asking
how many seats are covered, when unpaid seats expire, and whose link to share; the count leads,
then names and payment/deadline facts stay on each existing seat row. A separate finance page
would separate payment from the seats it describes, so the existing party panel keeps the ledger.
After the organizer's own hold expires, the same names and count remain in the thread's column,
with a single explanation and a schedule link; no booking controls survive. This is a small state
of an existing surface rather than a dashboard or new card stack.

### Home-screen entry on the Logbook — `/shop/[shopSlug]` (2026-11-10)

The one idea remains the day’s operational work; installation is a quiet device convenience below it.
The eye reaches the work before this unboxed, muted row, including on an empty or blocked day.
The sentence and platform’s own menu words carry the hierarchy without a new heading or decoration.
One available native install action is secondary, with a flush dismissal that holds on this device.
Installed, desktop, embedded, unsupported and dismissed states remove the row rather than explain it.


## Recorded collections and external returns — 2026-11-11

Billing answers how much was recorded received, the rate, and the credits on the last closed
month. Native currency headings prevent a yen amount from reading as dollars. The existing plan
panel keeps these facts together; a new finance dashboard would separate the fee from its terms.
The filled USD/JPY and original-rate-credit state was reviewed at 390 and 1280 pixels. Money and
period facts use the base 16px type, while the basis explanation remains secondary.

The roster keeps the original online source beside an incremental external receipt. An external
return asks only for money already returned, with a clear statement that Update sends no payment.
The partial-return form and deposit balance were reviewed on phone and desktop. Receipt amount
and method share FieldGrid’s caption/control tracks, and the method pills use 48px field targets.
The browser regression measures their top edges and keyboard focus on the pill, rather than on
its native radio dot.

The probe’s transparent waiver-action wrapper contains 6px of extra top space, not a painted
control whose label needs centering. Individual actions keep their own targets. Advisory pills
align at the row’s end and vary in width; their left edges are not a column. The reused size-4 SVG
class also covers different semantic positions, so its 33/138px starts do not establish an icon
column. A native radio has no separate outline because ChoicePill draws focus around the whole
rounded label. These four probe clusters are dismissed for those specific structures; they do not
waive checks on new painted controls or actual shared columns.

### Editorial scenes on the marketing journey, 2026-11-10

- **One idea:** a product demonstration belongs to a human dive day.
- **Arriving question:** can I picture my guests and crew here? The illustrations add a welcoming
  dock, a small teaching moment and a rental handover while the existing screens answer what
  the product does. The rental page uses its own gear-handover scene rather than a reused lesson.
- **Controls that dissolved:** no new controls. The demo still leads; artwork adds no carousel,
  modal, playback button, fabricated proof or secondary sales pitch.
- **Remove first:** captions beyond the short illustration label, then duplicate scenes on one
  page. The complete image remains visible at every width; no text is embedded or overlaid.
- **Composition:** considered a full-bleed photo-like hero behind the headline, and supporting
  editorial scenes beside the existing journey introduction or numbered steps. Chose the latter:
  it preserves the hero's product proof and first demo door, gives the content breathing room,
  and makes generated artwork visibly distinct from evidence. On phones, instructions remain
  before the supporting scene; the steps retain their reading order.

### Switching hub and guides — `/switching`, `/switching/[competitor]`

**Composition, 2026-11-11 (#4276).**

- **One idea:** compare the working dive day before deciding whether to move records.
- **Arriving question:** “Will this improve my shop, and what do I lose or have to do?” The
  competitor-specific opening and keep-or-leave comparison answer fit; the Today sample shows
  the promised workflow before the guide asks for an export.
- **Controls dissolved:** the repeated four-fact hero grid and duplicate FareHarbor decision
  section are removed. One primary demo action leads each opening; product references and
  migration details remain secondary.
- **Remove first:** export reference detail stays disclosed below the decision. The honest
  import scope, live-booking work and original signed documents remain explicit because those
  change the decision, rather than decorate it.
- **Composition:** reason to compare → sample dive day → incumbent strengths and tradeoffs →
  personal help and practical preparation. The hub chooses an existing workflow, including Peek;
  every guide shares the same rhythm while retaining source-specific limits. The sample is
  labeled, never presented as customer evidence.

## Recording a received purchase

**One idea:** record a fact about money already received, without pretending to collect it.
The questions are who paid, what was received, by which method, and which included amounts are
excluded from the DiveDay fee. The Money index opens one receipt panel with received-price lines,
then included tax/tip and external-reference fields; the total and explicit Record action close it.
A separate catalog/cart composition was rejected because it implies inventory or payment acceptance.
Returns belong on the receipt, under an explicit already-returned-money label, with the remaining
amount, reason and recent staff history beside them; booking marks stay with the booked seat.

The filled receipt, already-returned-money form and partial-return history were inspected at
390 and 1280 pixels. Original included tax and tips remain beside original receipt lines after a
return; refunded and still-held totals use a separate current balance and the 16px money ramp.
Read-only labels no longer say optional, and absent action menus leave no header gap. The final
18 probes reported no flags; the focused browser regression checks the original tax and remaining
balance after a partial return, including the balance's computed type size.

### First-arrival demo choices — demo banner

**Built 2026-11-11 (#4318).**

- **One idea:** give a visitor one recognizable job to try before they learn the staff navigation.
- **Question on arrival:** where do I begin? Three named places open a working screen as the
  matching role; they do not ask the visitor to understand roles first.
- **Controls that dissolved:** no separate tour, modal or next button. Three quiet links share
  one compact strip with a dismiss action. The existing role menu remains the repeat-visit control.
- **Remove first:** any explanatory sentence above the choices. Their names carry the instruction.
- **Composition:** a short strip under the current-role row, wrapping each action whole on a
  phone. A modal would hide the product the visitor came to try, and three cards would compete
  with Today. Dismissal lasts for the tab's demo session.

### Marketing hierarchy — 2026-11-11

Home leads its records section with arrival and a sample review. It is one setup section, with portability available through a quiet inline link to the canonical export details. The illustrated booking-to-recap journey follows the hero; the compact origin account follows that practical journey. About keeps the origin story, company account and founder signature, followed by two operational standards and the setup/support section. Removing the commercial standards leaves a complete two-card row; records ownership and backups live with the practical support facts. Ordinary feature pages keep their proof screens, contextual demo doors and checklist, with one quiet Pricing link beside the included-plan sentence. The separate export strip and hero price line are removed. The pricing ledger above is the place for worked fee examples. The arriving question is what the crew can do with the product; commercial reassurance is available where that question arises, without becoming every page’s argument.


Rendered review at 390 and 1280 pixels covered Home, About, Product, Pricing, setup, switching and all twelve feature pages in English and Spanish, plus seven English switching guides. The practical journey and approved artwork remain readable before Home’s compact origin account. About’s two operational cards fill their row without a vacant cell, and the retained records fact has a separate export-link row. Feature breadcrumbs now keep a 44px target; the removed export strip leaves a clean transition to the demo. The phone checklist remains disclosed.

The arriving questions determine the composition: Home shows what a crew can do; About shows why the builders care and how they help; Product and feature pages connect each job to its proof screen; Pricing explains the actual charge; switching explains a realistic move; setup makes a human request concrete. Demo remains the primary action, setup the secondary one, and pricing/export are quiet destinations. The first elements to remove were the repeated commercial cards and export pitch; the remaining controls answer distinct questions. The pricing examples use a compact ledger instead of another card grid.

Independent review confirmed and then rechecked two fixes: About’s export link ran into its sentence on desktop, and feature breadcrumbs had 18px targets. Both now pass browser geometry regressions and new phone/desktop captures. Remaining probe flags describe separate mockup/editorial alignment systems, a deliberately faded static gear-chip row, the choice-pill wrapper’s visible focus ring, a visible Spanish status label extending its measurement box, and a decorative rule yielding to a long eyebrow. None hides text or an interactive target in the reviewed images. The Home description shell reserves Spanish’s five phone lines (English uses four) and three desktop lines. The inherited longer Spanish title has a separate loading-shell follow-up, issue #4372.

### The group seat picker — `/claim/[token]/group`

The arriving question is “Which seat is mine?” One list of remaining companion seats opens each
seat’s existing claim form. The organizer shares one group link beside the retained individual
links. Unnamed seats read Guest 2, Guest 3 and so on until claimed. Payment due at the shop says
so without presenting an unpaid seat as already paid. Medical, payment and organizer prep facts
stay off this invitation. The empty state says every seat has been claimed.

**Amended 2026-11-11 (#4332, authored course meeting places):** the course editor accepts an optional meeting place per plan day and prompts for learning-material access instructions. The public and printable course plans show that authored place; the enrolled student's actual dated meetings pair it only when the session covers the complete plan. Saved arrival cards retain those dates and places, use course-start wording, and preserve scheduled hotel pickup precedence. Partial sessions do not infer a place from activity prose. The separate online course materials fee keeps its own price line.

## Public staff introductions (#4383)

The buying pages introduce the people who choose to appear, in their own words. Divers arrive asking who leads the day, which languages they speak, and whether the person feels familiar; the first name, chosen role, diving year, languages and description answer those questions together. An inline introduction beside its picture keeps the person and their words together; a separate profile page would make the diver leave the booking, so the inline composition is used. The shopfront shows the team; course and trip details show only assigned people available for those dates, with the trip's introductions inside its existing detail disclosure. The editor lives beside the person's existing name visibility control, with an explicit separate publication choice, optional fields, bounded pictures and immediate withdrawal; the shop can hide the display through Features.


## Public course catalog: a first step before an agency (#4384)

The catalog’s one idea is to help a visitor choose the kind of course they need, then choose a date.
A newcomer asks whether they can try diving, earn their first certification, or return after a break;
the shop’s matching offers and up to three bookable dates answer that before agency tabs.
Each date is its own link on the course, with seats left, rather than a detached booking button.
The first thing to remove is an explanatory caption: the three plain door labels already do that work.
A boxed three-card introduction was considered; the chosen open three-column list uses type and top
rules so it introduces the catalog without competing with the shop’s course titles or date links.

## Public schedule: room for the party (#4378)

The schedule lets a visitor ask whether their party fits before opening a departure.
A visible count from one to eight leads the filters, while every boat keeps its seat count and link.
The control changes the URL; the trip’s live booking count sets the actual upper bound.
A short boat’s muted title repeats no claim of availability: its words name both seats left and party size.
A separate party-search panel was considered; keeping the count on the existing filter form preserves
one list and puts the question beside its answer without introducing another browsing surface.


## Public schedule: evidence for the day (#4377)

The ledger helps a visitor picture a real day while keeping each departure one object to open.
Its first planned site may supply a small photo; one extra fact answers what the crew posted for a
departure in the next 48 hours, otherwise what eligible recent logs record at that site.
Neither image nor fact creates another control, and a row without evidence keeps its existing shape.
Descriptions and badges are the first things to remove: they turn the list into repeated pitches.
A card grid was considered; the retained ledger keeps day scanning, seat counts, and the single row
link together while evidence remains subordinate to the departure’s title.

## Staff navigation and departure controls — UI cleanup, 2026-11-12

- **One idea:** the staff navigation names each destination; the departure roster helps the desk choose whom to invite; the manifest records the crew's own current word.
- **Arriving question:** the main Trip page already has Schedule in global navigation, so its extra parent link can go. Boat mode hides that navigation, so its manifest retains the Schedule escape. The past-diver disclosure answers who else is eligible on request, with the same last-dive context and offer action as the visible rows.
- **Dissolve controls:** the existing native disclosure owns its summary and the rows retain their own actions; a separate page or another navigation link would split the task. The stage words remain independent controls, not an automatic next step.
- **Remove until it breaks:** removing the main Trip backlink does not remove Schedule from the shell; removing it from boat mode would leave a crew member without the same immediate escape. Removing stage separators makes the time relationship look like a tab switch; making all arrows one-way conceals the Out ↔ Surface loop on a two-dive trip.
- **Phone geometry:** the equal navigation targets preserve full names and a 44px minimum; at enlarged text the rail scrolls rather than widening the document. Stage targets remain 56px, and neither the sequence marks nor the disclosure assert that a roll call is complete.

### Computer dives on a person’s record

The screen answers which personal computer recordings belong to this diver and what was imported.
Staff arrive asking which files are readable, whether their dates and units are known, and whether a recording already exists.
A separate upload wizard would hide history while a stacked card composition would spend a box on every recording.
The chosen composition puts an explicit file review above a chronological ledger, with each recording’s profile, gases, notes and deletion controls in its own disclosure.
Source local time and its offset or unknown zone stay visible in the recording details; confirmation names the person before any write.

The controls stay attached to their objects: the native summary opens a recording, and its
annotation and reversible deletion remain there. File review, timezone acknowledgement and target
confirmation cannot dissolve into defaults because they establish which person's evidence is being
imported. Removing individual record cards leaves the ledger readable; removing source units or the
unknown-zone state would make the evidence misleading. The light review's pixel probe covered 24
records with no flags; the independent critic's empty-state and duplicate-counter findings were
reproduced and corrected.

Online-logbook import extends the same ledger: the arriving question is how to bring this person's
own records over without changing the shop's dive evidence. One source chooser reveals relevant
beta guidance; optional CSV mapping expands only when requested. Replacing it with a wall of vendor
connection buttons would imply integrations we have not established. Mapping cannot dissolve into
inferred dates or units because the explicit choices establish the meaning of the evidence.

The review keeps the chosen mapping visible and frozen beside the source file, followed by selected
dives and named-person confirmation. Calendar-only evidence says time and timezone are unknown.
After saving, “Import more files” resets the review without suggesting it undoes saved records;
record deletion stays in each record's disclosure. Empty history has no downloads; populated or
soft-deleted history retains both authorised exports. Each section owns its actions, so a desktop
history download beside its heading need not align with the upload or confirmation button.

## Local customer-import mapping (2026-11-16)

The screen’s one idea is the file becoming an explicit preview before any roster write. Staff arrive asking which source column is the customer’s name or email, which rows already match the roster, and how to correct skipped rows. A separate mapping page was considered; inline column selectors keep each correction attached to its source header and the resulting preview. Roster outcomes appear in the existing row, recovery downloads contain only rows needing attention, and an explicit notice explains the reduced authority of manually mapped evidence. Mobile selectors stack and the existing preview retains its horizontal-scroll affordance; rendered mobile and desktop review remains pending because this session’s browser, port, and artifact actions are restricted.

## Course preparation follow-up — 2026-11-16

The existing Course preparation band answers who still needs help before this session and who is working with them. Students remain one row each, with missing preparation categories derived from the existing readiness and materials records; attention comes first, completed rows are quieter, and textual gaps wrap on phones. An inline claim or release control keeps ownership beside the student; a separate task board was considered, but would split ownership from the records that clear the work. Claiming shows work in progress and never marks forms, payment, certification, or materials complete. The private instructor/manager audience, category-only held-identity and medical follow-up, live session recomputation, and existing feature switch remain in force.

## Promotional trip credit (2026-11-16)

The diver file’s credit row answers how much promotional value remains in each original currency. Opening it shows the same diver’s eligible unpaid fare rows, credit history, and the owner/manager’s explicit grant action. A separate credit settings page was considered; keeping actions in the diver file preserves customer identity and puts the fare beside the action that consumes value. Granting again requires an explicit new intent, and successful settlement names applied credit and the remaining balance without claiming cash was received. The narrow fare limits remain visible; mobile uses wrapped fare rows and stacked fields, while rendered mobile/desktop verification remains restricted in this session.

## Complimentary classroom recovery (2026-11-16)

Source-based implementation of Astra’s classroom recovery design. Cancellation and refund status stay first; a separate classroom section shows arrangements, capacity and coordinator, then distinct prepared offers and confirmed places. Activity management is separate from departure cancellation. Existing fields, choice groups, typography and status primitives carry the form; facts and controls stack on phones and wrap long names and Spanish labels. Refusals preserve drafts, and confirmation only appears after persistence. Anonymous promised places remain visible and require explicit cancellation.

The public schedule shows only activity title, time and location with a neutral person-less inquiry. It never displays the roster or coordinator’s private name. Disabled requests fall back to existing shop contact information or a manually relayed message. Browser/port/artifact restrictions prevented a rendered phone/desktop audit; authored functional and visual specs are not execution or geometry evidence.
