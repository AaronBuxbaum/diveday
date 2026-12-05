# 20260724-course-admission-standards — PADI-sourced entry-level ratio gate

- **Status:** Accepted, **amended 2026-08-02** (see [Amendment](#amendment-2026-08-02--intro-session-ratio-scope-undo-and-crew-changes)), 2026-10-27 and **2026-11-04** (see [Amendment](#amendment-2026-11-04--an-undo-asks-every-gate-a-sale-asks))
- **Date:** 2026-07-24

## Context

H-20260724-certification-levels-agency-rules (docs/product/human-decisions/README.md) left the exact per-agency ratios, depth ceilings,
minimum-age/Junior rules, and medical-exception process as "must verify — needs the operator's
agency-specific input," alongside the already-accepted conservative baseline (DSD/OW ungated,
AOW+ requiring a verified Open Water card, instructor-led sessions blocked until staffed). The
product owner decided (2026-07-24) that DiveDay should use PADI's and SSI's own published
standards directly — described as consistent enough across agencies to trust, including from
ordinary web sources — rather than waiting on a shop-by-shop agency briefing.

This ADR resolves the **in-water instructor:student ratio** piece of H-20260724-certification-levels-agency-rules with real enforcement,
and records the depth-ceiling and minimum-age numbers as documented reference data. It
deliberately does not build numeric depth-ceiling or minimum-age *enforcement* — see
Alternatives/Consequences for why, and what would be needed to add them.

### Sourced standards

- **Open Water Diver training dives (open water):** maximum 8 students per instructor, +2 per
  certified assistant, ceiling 12 per instructor.
  ([PADI Standards: Ratios and Depths](https://deepstop.wordpress.com/2008/11/17/padi-standards-ratios-and-depths/);
  corroborated by multiple dive-shop course pages.)
- **Confined water training:** maximum 10 students per instructor, +1 certified assistant per 4
  additional students.
- **Discover Scuba Diving (DSD):** minimum age 10; maximum depth 6 m/20 ft confined water, 12
  m/40 ft open water; open-water ratio was recorded here as matching the Open Water training figure
  (8:1). **That last claim is the one this ADR's 2026-08-02 amendment withdraws** — see the
  confidence note immediately below, which turned out to be the finding, not a caveat.
  ([PADI Discover Scuba Diving FAQs](https://blog.padi.com/discover-scuba-diving-faqs/);
  [Discover Scuba Diving Program Age and Depth Limits](https://www.private-scuba.com/courses/discover-scuba-diving-program-limitations.html).)
  **Confidence note (resolved 2026-08-02):** these two DSD sources were a PADI marketing blog and a
  third-party dive-shop page, not PADI's Instructor Manual / General Standards and Procedures
  (member-only). A `dive-domain-expert` review of this ADR flagged that DSD participants have had
  zero prior water time (unlike OW students, who complete confined dives first), and some operators
  run DSD tighter than the certification-course ratio as a matter of prudence — this ratio number
  was the single line item in this ADR worth a direct PADI/manual check before leaning on it
  operationally. The product owner has since supplied the real Instructor Manual figures — 4:1
  confined water, 2:1 open water, both tighter than the 8→12:1 figure this ADR had been applying to
  DSD — and the gate now enforces them separately from the Open Water figure; see
  [20260802-dsd-instructor-manual-ratio](20260802-dsd-instructor-manual-ratio.md) (HD-6).
- **Open Water Diver:** minimum age 15 (10 for Junior Open Water); depth ceiling 18 m/60 ft.
  ([PADI Certification Rules and Requirements](https://blog.padi.com/padi-certification-rules/);
  [How Old Do You Have To Be to Scuba Dive?](https://blog.padi.com/how-old-do-you-have-to-be-to-scuba-dive/).)
- **Junior Open Water Diver (age 10–14):** ages 10–11 capped at 12 m/40 ft, must dive with a PADI
  Professional or certified parent/guardian; ages 12–14 reach 18 m/60 ft with any certified adult.
  ([Junior Open Water Diver vs. Open Water Diver](https://blog.padi.com/junior-open-water-vs-open-water/);
  [PADI Scuba Diving Restrictions](https://blog.padi.com/padi-diving-restrictions/).) Already
  recorded in [glossary.md](../../product/glossary.md#certification) as domain reference.
- **Advanced Open Water Diver:** depth ceiling 30 m/100 ft — the same number for PADI and SSI.
  ([How Deep Can Open Water vs. Advanced Divers Go?](https://blog.padi.com/how-deep-can-open-water-vs-advanced-divers-go/);
  [SSI Advanced Open Water Diver](https://www.divessi.com/en/advanced-training/scuba-diving/advanced-open-water-diver).)
  **Junior Advanced Open Water (age 12–14):** 21 m/70 ft.
  ([How to Upgrade a PADI Junior Open Water Diver Certification](https://blog.padi.com/how-to-upgrade-a-padi-junior-open-water-diver-certification/).)

## Decision

> **Amended 2026-08-02.** The paragraph below describes the original single-ratio gate. Intro
> (DSD) sessions no longer take the 8/12 figure — they take PADI's real Instructor Manual DSD
> figure ([20260802-dsd-instructor-manual-ratio](20260802-dsd-instructor-manual-ratio.md), HD-6) —
> and the "scoped to PADI" clause below now applies only to the entry-level figure. See the
> [Amendment](#amendment-2026-08-02--intro-session-ratio-scope-undo-and-crew-changes) at the end of
> this ADR for what actually ships now. The rest of this ADR (crew re-read, continuing-ed
> exclusion, reference data) stands unchanged.

**Enforce the entry-level in-water ratio as a real booking gate, scoped to PADI courses only.**
`src/lib/training/course-ratios.ts` encodes `entryLevelCourseCapacity(instructorCount, assistantCount)`: 8
students per instructor, +2 per certified assistant (a Divemaster assigned as trip crew, in
DiveDay's role model), capped at 12 per instructor. **As of
[20260802-dsd-instructor-manual-ratio](20260802-dsd-instructor-manual-ratio.md), this 8→12:1 figure
governs Open Water training dives only — a DSD session (`courses.isIntroCourse`) now enforces its
own, tighter, real Instructor Manual ratio (2:1 open water) instead.** `src/db/bookings/bookings/`'s
`createBookingRecord`
applies it to a course session only when **both** `courses.agency === "padi"` **and** the course
carries no `minimum_certification_level` — the existing "DSD/OW, no pre-existing C-card gate"
bucket the accepted baseline already established — alongside (not instead of) the trip's own
stated capacity; whichever is stricter binds. A session exceeding its ratio returns a new
`course_ratio_full` booking-outcome reason, surfaced to the public booker, the staff roster, and
the diver-profile booking flow (`TripNoticeBanner.tsx`, `schedule/[id]/_components/types.ts`,
`divers/[personId]/_components/NoticeBanner.tsx`).

**The agency check matters, not just for correctness in principle:** `courses.agency` is shop-set
free text (`src/features/training/courses/store.ts`), so an SSI (or NAUI, etc.) Open Water course is a real, ordinary
row in this schema today, not a hypothetical. The sourced ratio above is a PADI figure; DiveDay has
not independently sourced an SSI number. Applying PADI's ratio to a non-PADI course would be a
wrong-but-confident safety control — worse than the pre-existing state (capacity-only) — so
non-PADI ungated courses fall back to capacity alone, same as before this gate existed. This is
resolved with a code check (`course.agency === "padi"`) and a dedicated test
(`src/features/training/courses/store.test.ts` — "does not ratio-gate an ungated course from a non-PADI agency").

**The trip's currently-assigned crew is re-read at every booking**, so the ratio ceiling can also
*fall* after divers are already booked — a manager pulling the assigned Divemaster or instructor
off a session for an unrelated reason, after 8 divers are already on the roster, leaves that
session over its own ratio with no code-level block (matching the existing `course_unstaffed`
gate's booking-time-only reach, and deliberately never retroactively cancelling an already-paid
seat). The trip Overview page (`trips/[id]/page.tsx`) surfaces a non-blocking staff warning when
`booked > entryLevelCourseCapacity(currently-assigned crew)`, so the moment is visible before the
boat sails even though nothing is auto-invalidated.

**`tripAssignments` (trip crew) carries no per-trip role** — it is just `(tripId, personId)`; the
"instructor" / "divemaster" distinction used here comes from the person's *global* `personRoles`
tag, not anything scoped to what that person is actually doing on this specific trip. A Divemaster
assigned to a session as, say, the boat captain counts identically toward the ratio's "certified
assistant" bonus as one actually in the water shadowing the class. This is a pre-existing modeling
gap in the crew-assignment schema, not introduced here, but this ratio gate is the first place it
becomes safety-load-bearing rather than cosmetic — worth a dedicated look if DiveDay ever needs
crew roles that are per-trip rather than global.

Non-intro continuing-education courses with `minimum_certification_level` set are **not**
ratio-capped at booking. If a shop clears that prerequisite, a PADI continuing-education course
can receive the entry-level booking cap; that cap is not evidence of its actual in-water ratio.
This does not mean there is no agency ratio:
the applicable standard may be tighter for a particular dive, age or equipment and cannot be
reconstructed from the departure alone. See the 2026-10-27 amendment below.
**One exception worth flagging, not resolving here:** Rescue Diver's in-water scenario/stress-test
day is widely treated as needing tight, hands-on supervision — a `dive-domain-expert` review raised
this specifically as worth checking against a real published number before assuming "no ratio
needed" covers every continuing-ed course, rather than just AOW-style dives under looser
supervision. Left unenforced here pending that check, same as before this change (no regression).

**Record the depth-ceiling and minimum-age standards as documented reference data, not enforced
gates**, in the glossary and this ADR. DiveDay does not currently store a numeric dive-site depth
(`dive_sites.depth_range` is deliberately free text, e.g. "12–18m") or a diver's date of birth —
so there is nothing to compare a Junior age-band or depth ceiling against at booking time. The
existing `minimum_certification_level` gate on courses and dive sites is *how* staff already
encode a depth ceiling today: picking AOW for a site whose real depth exceeds 18 m is the
enforcement mechanism, informed by the numbers recorded here.

## Alternatives considered

- **Also enforce minimum age / Junior depth ceilings now.** Would require: a new
  `people.date_of_birth` column (new PII, collected from potentially-minor divers), a UX decision
  for *where* it's collected (profile edit? booking? check-in?), and — the harder call — whether a
  *missing* date of birth fails closed (blocking every existing diver from every entry-level course
  the moment this ships, matching this codebase's prevailing fail-closed convention for
  waiver/cert gates) or fails open (an advisory-only nudge, no regression risk, but a real gate
  only in name). That fail-open/fail-closed choice has production blast-radius the numeric-standard
  question does not, so it is left for a scoped follow-up decision rather than folded into "trust
  the PADI numbers."
- **Convert `dive_sites.depth_range` to a structured min/max and enforce a numeric depth ceiling
  per diver.** Free text was a deliberate choice for that field; converting it and adding the
  parsing/validation is materially more scope than the ratio gate, and the existing
  `minimum_certification_level` site gate already does the job today, just without a machine-checked
  link back to a real number. Left as a future refinement if a shop's site catalog wants it.
- **Model PADI's confined-water ratio (10:1) too.** DiveDay's trip model has no confined-water
  concept — a trip is one dated open-water outing — so only the open-water figure (the tighter,
  more conservative of the two) applies.

## Consequences

- A PADI shop running an entry-level course session with only one instructor and no Divemaster
  aboard now has a real 8-seat ceiling, independent of whatever capacity they set on the trip —
  closing a real safety gap where a DSD/OW session's public "capacity" could imply more room than
  PADI's own ratio permits.
- Assigning an additional instructor or a Divemaster to trip crew immediately raises the ratio
  ceiling for that session (booking-time check, same as the existing capacity check) — no schema
  change, no migration. The same re-read means the ceiling can fall too if crew is reduced after
  booking; the trip Overview's non-blocking warning is the mitigation, not a hard block (see
  Decision).
- A non-PADI shop's ungated course (SSI, NAUI, etc.) is unaffected by this change — capacity-only,
  same as before — until an agency-specific ratio is sourced and added.
- H-20260724-certification-levels-agency-rules's "must verify — needs the operator's agency-specific input" note for **PADI** ratios is
  resolved; the minimum-age/Junior-depth piece stays open pending the DOB-collection and
  fail-open/closed call above; a non-PADI ratio and Rescue Diver's specific supervision needs stay
  open pending their own sourcing.
- Safety-critical surface (course/cert gating) — carries a `dive-domain-expert` review before
  merge per AGENTS.md.

## Amendment 2026-08-02 — intro-session ratio: scope, undo, and crew changes

**What changed.** The `dive-domain-expert` confidence note above — that DSD participants have had
zero prior water time and that the 8:1 figure was sourced from a PADI marketing blog rather than
the Instructor Manual — was recorded as a caveat and then not acted on. A review
([comprehensive-review-20260802](../../product/archive/comprehensive-review-20260802.md),
finding DOM-H2) found the consequence: the gate did not merely fail to protect a DSD session, it
**certified an overloaded one as compliant**. A single instructor with two Divemasters aboard could
take twelve first-time, uncertified people into open water and the booking gate would say yes.

**The number is now sourced.** HD-6 is resolved: the product owner supplied PADI's Instructor
Manual DSD figures — **4 students per instructor in confined/pool water, 2 students per instructor
for the open-water dive, with no assistant bonus** — and
[20260802-dsd-instructor-manual-ratio](20260802-dsd-instructor-manual-ratio.md) records them.
At the time DiveDay's trip model had no confined-water session type, so **only the 2:1 open-water
figure was enforced**; since 2026-11-16 an intro session on a pool departure takes the 4:1
confined figure (the [2026-11-16 amendment](20260802-dsd-instructor-manual-ratio.md#amendment-2026-11-16--the-pool-takes-the-confined-figure)). This amendment covers the
scope and machinery around that figure, not the figure itself.

**What ships now.**

- A course session whose course row has **`courses.is_intro_course`** set (DSD, Try Scuba) is
  gated at the DSD open-water figure — **2 students per instructor with no assistant bonus** —
  encoded as `INTRO_COURSE_RATIO` in `src/lib/training/course-ratios.ts`, *derived from* `DSD_RATIO` so the
  one sourced number and the rule that enforces it cannot drift apart. A certified assistant buys
  an intro session nothing.
- **The intro cap applies to every agency**, unlike the entry-level figure. The DSD number is
  PADI's, but the *reason* it is tighter — intro participants have had zero prior water time — is
  agency-independent, and PADI's own framing of the standard says exactly that. Scoping it to PADI
  (as the gate first shipped) left an SSI or NAUI Try Scuba with **no ratio at all** — worse than
  the 8/12 rule this amendment was written to remove, because the trip's capacity (12, 20) became
  the only limit. The PADI check stays on the entry-level branch, where the cited 8/+2/12 figure
  actually lives.
- A **non-intro** PADI course session with no `minimum_certification_level` (the Open Water
  training dives) keeps the original **8 base / +2 per assistant / 12 ceiling** figure, unchanged.
- Non-intro continuing-education courses with a prerequisite stay uncapped by this rule; clearing
  the prerequisite can select the entry-level booking cap as described above.
- Which booking-cap ratio (if any) a session carries is decided by `courseRatioKind()`,
  with `courseRatioRule()`/`courseSeatCapacity()` on top of it — consumed by booking and staffing
  advisory callers (`src/db/bookings/bookings/` for both `createBookingRecord` and `restoreBooking`, and
  `courseCrewGap`'s consumers in `src/features/crew-and-boats/staffing/store.ts`, `src/features/day/today/today-reader.ts`, and the trip Overview
  page). The predicate was previously written inline in three of those, which is how it would
  drift again.
- **Every seat-granting write answers to the cap, including undo.** `restoreBooking` (the undo of a
  roster removal) checked the trip's capacity only, so on a two-seat intro session a manager could
  remove a diver, let a walk-up take the freed seat, tap Undo, and put a third uncertified
  first-timer on one instructor with no refusal at all. It now applies the same
  `courseSeatCapacity` check and returns a `course_ratio_full` outcome, with its own staff notice.
- **A crew change is always recorded, never refused.** `setTripCrew` and `changeTripCrew` used to
  return a bare failure when the proposed crew's capacity fell below the booked count. At a
  two-seat intro ratio that is the ordinary morning — an instructor calls in sick on a session
  booked legally under the previous rule — and refusing meant the system insisted she was aboard and
  the printed manifest listed crew who were not on the boat. The change is written; the resulting
  gap surfaces as the non-blocking `over_ratio` advisory; new bookings are still refused at the
  tightened cap in `createBookingRecord`. Removing a course session's **last instructor** still
  blocks, unchanged — that is the separate `course_unstaffed` rule.
- **The over-ratio warning no longer quotes the wrong standard.** One generic string served both
  rules, so a DSD session read "2 divers booked, crew covers 2 under PADI's published entry-level
  ratio (8 per instructor, +2 per certified assistant)" — arithmetic that visibly does not work,
  citing the Open Water figure at a session governed by the DSD one, and prescribing the one remedy
  (assign a divemaster) that cannot move an intro cap. `courseCrewGap`'s `over_ratio` now carries
  which `ratio` it was measured against, and the intro wording cites PADI's Discover Scuba
  open-water figure, says an assistant does not raise it, and interpolates the per-instructor number
  from `DSD_RATIO` rather than spelling it into the message bundle — so the copy cannot drift away
  from the cap the gate enforces, which is precisely how the previous string went stale.
- An intro session stays gated **even if a `minimum_certification_level` was typed onto it**:
  nobody on a DSD holds a card, so a stray value must not be able to switch the tightest cap in the
  product off.
- `courses.agency` comparisons are now normalized (trimmed, lowercased) at the single comparison
  site (review finding DATA-L2). The column is plain shop-set text, so a shop that typed `"PADI"`
  silently lost the ratio cap entirely — the safety control was one capital letter from off.
- No new refusal code: an over-ratio intro booking returns the existing `course_ratio_full`
  reason with the tighter capacity, so no new analytics enum value or locale surface.

**Consequences of the amendment.**

- A shop whose DSD sessions routinely ran 6–8 participants per instructor will start hitting
  `course_ratio_full` at the third booking. That refusal is the sourced standard, not a
  DiveDay-invented margin.
- Trips already booked over the new cap are **not** retroactively cancelled — same posture as the
  original gate. They surface as the non-blocking `over_ratio` crew gap on the trip page, the
  staffing coverage list, and the Today queue.
- The 8/12 entry-level figure's own sourcing (a blog, not a manual) is unchanged and still
  unverified. This amendment narrows *where* it is applied; it does not verify it.
- An SSI/NAUI shop that runs taster sessions is now gated where it previously was not.
- Because crew changes are recorded rather than refused, a session can now sit over ratio because of
  a *deliberate* staff action, not only a data import. That state is visible in three places and
  cannot grow — no further seat is sold — but nothing forces it to be resolved before the boat
  sails. Making `over_ratio` block departure would need a "session is ready to sail" concept the
  trip model does not have; the roll-call/manifest work is where that would belong.
- Still open under HD-6: the Rescue Diver scenario-supervision figure. Rescue and other
  continuing-ed courses remain unratioed pending that number.

### Recorded, not fixed: the cap counts seats, not students

The ratio is applied to the **trip's booked count**, because the course lives on the trip
(`trips.course_id`), not on the booking (`src/db/bookings/bookings/` counts every non-cancelled booking on
the trip). Two consequences follow, both pre-existing and both sharpened by the tighter 2:1 figure:

- **A mixed boat over-refuses.** A departure carrying 2 DSD participants and 8 certified fun divers
  is one trip with one `course_id`, so the third booking of *any* kind is refused and a certified
  diver is shown `course_ratio_full` — a ratio that has nothing to do with them.
- **The common way a small shop sells DSD is invisible to the gate.** Two DSD participants riding
  along on an ordinary two-tank trip that carries no `course_id` are capped by nothing at all. The
  tightest safety control in the product does not see them.

Fixing either needs the course (or at least "this seat is an intro participant") to be a property of
the **booking**, so the cap can count students rather than seats and a mixed boat can be counted
correctly in both directions. That is a data-model change with its own migration and UI, out of
scope for this amendment; recorded here so the limitation is not mistaken for coverage.

## Amendment 2026-10-27 — continuing-education training marks fail closed

The owner chose to keep affected training marks from relaxing a site's certification requirement
until stricter in-water conditions are modeled (issue #2829). The [2021 PADI Instructor Manual](https://pro-cms.padi.com/sites/default/files/documents/training-hub/79173_Instructor_Manual_2021_EN.pdf)
gives an Advanced Open Water general ratio but does not permit assistant increases on Deep dives;
other adventure dives may differ. SSI's current [Advanced Adventurer standards](https://training.divessi.com/us/course/scuba-training-standards-and-procedures/continuing-education-programs-1/advanced-adventurer)
also vary by student age and dry-suit qualification. These sources were checked 2026-10-27; the
older PADI manual is evidence of the conditional rule, not verification of its current edition.

`trainingCourseRatioRule` is distinct from the unchanged booking cap, which can still select an
entry-level cap for a PADI continuing-education course whose prerequisite is blank. That booking
cap does not verify the actual in-water ratio. A higher certification rung or a
continuing-education template cannot become entry-level training merely by clearing the shop's
prerequisite; an unclassified non-intro shop course is not assumed to be Open Water. A mark can
still record the training relationship and its forms, but it does not claim ratio-backed coverage
or lower the site's certification requirement. An explicit Open Water or intro course retains the
existing rule. These rules do not record actual underwater groups, a session's Deep dive, student
equipment or all agency conditions. An unmodeled marked seat also prevents ratio-backed training
coverage for other marked seats on the departure: separate session rosters do not establish the
underwater groups or instructor loads. The earlier provisional aggregate figures do not establish
compliance, and no continuing-education ratio has been enabled here.

## Amendment 2026-11-04 — an undo asks every gate a sale asks

The 2026-08-02 amendment made `restoreBooking` re-ask the ratio, and the undo answered to the cap
alone. Undoing a removal or a "Not here" is a seat-granting write all the same: a session that has
lost its instructor since, a prerequisite card deleted since the sale, or a date of birth recorded
since that puts the student under the course's minimum age all let the seat back (issues #3769,
#3686). The owner chose to ask the undo the sale's own questions. There is one door rule now, not a
sale row and a restore row: `decideCourseAdmission` asks staffing, the card, the age and the ratio
of every door, and `restoreBooking` and `undoBookingNoShow` refuse with the sale's codes
(`course_unstaffed`, `course_prerequisite`, `course_min_age`), leaving the seat released. A
refused no-show undo writes its reason to the trail. Trip admission's level, specialty and nitrox
checks are not re-run on an ordinary departure's undo; boarding readiness still asks them.

In the same change, a **training mark** lowers only a site's certification requirement at the sale,
as boarding already did: a level the departure itself sets always stands (issue #3776). The Open
Water default a new non-course departure starts with is not a level anyone set: until a person
changes the level, `trip_requirements.minimum_certification_is_default` marks it, and a duplicate
or a series roll carries the source's flag with its other gates. Where the departure's one site
states a level, both gates read the default as the site's, so a mark may lower it; where no site
states a level, the default is the only level anyone stated and it stands (issue #3872, Aaron on
#3839 2026-11-04; domain reviews of #3909). Storing the default as no level was rejected: it would drop the Open Water gate for
every unmarked uncertified diver.

On a departure of two or more planned dives the mark cannot name the training dive, so it lowers
**only the default**, and every site keeps its own stated level unlowered (issue #3910, Aaron
2026-11-05, option B): a trip-wide default with no level of its own never outranks the course
instructor's judgment on any dive of the day. `trainingDiveReach` (`src/lib/training/training-mark.ts`)
names the reach, and readiness and the sale both fold through `markedTrainingRequirement`.
Following option B and the dock review of #3910, a one-dive departure at a known site that states
no level lowers only the default too, the same as two dives, and a departure with **no site
entered** lowers nothing, whatever its dive count, because nobody knows where the boat is going.
The rule a desk keeps is one sentence: a mark never lowers a level a person stated, and needs the
sites entered. This replaces the earlier rule above that the default stands where no site states
a level.
