# `src/lib/gear/rentals.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## NOTHING_RENTED

"This diver rents nothing" — every `rents_*` flag off, from the one list that
defines them.

**Every writer that can create a `rental_fit_profiles` row lays this under
its insert**, and none may spell eleven `false`s of its own: the walk-up
self-registration and the contact importer, which record sizes without
claiming the diver asked for equipment, and all four writers in
`src/db/gear/rental-fit.ts` — the fit forms, the diver's note, the diver's shelf
and the evening's "keep it". Five of the eleven columns defaulted to `true`
when this was written, so a column no form asked about arrived as a claim —
six unasked-for pieces on a packing list. They default to `false` now, which is why
`recordRentalFit` no longer lays this under its own
insert. It stays under the rest because a row created **claiming nothing** is
what makes it safe for the next writer to stamp `fit_stated_at` on a row it
did not create, and because the self-registration and the importer are
*stating* that this diver rents nothing rather than declining to say.

The cast is load-bearing and cannot check itself: `Object.fromEntries` types
as an index signature, so a member of {@link RentalFitField} with no
{@link RENTABLE_ITEMS} entry would be missing from this object and the cast
would say otherwise — the one column left at its `default(true)` on every new
row, with nothing red. `rentals.test.ts` holds that line by checking both
lists against a hand-spelled `Record<RentalFitField, true>`, which the
compiler will not let be short a member.

## nitroxAvailableOn

Whether a diver may ask for enriched air on *this* departure: the shop fills
nitrox, **and** the course being taught permits it
(`courses.nitrox_compatible`).

The shop's catalog alone was the whole answer until courses got a say, which
put a nitrox tick box on the booking page of an Open Water class at any shop
that fills nitrox at all — a request the course cannot honour and no student
on it could clear anyway (a fill needs a verified card, src/db/gear/nitrox.ts).
Whether a course runs on air is a fact about the course, so the shop answers
it once on the course page instead of every session inheriting the boat's
answer.

A trip with **no course** passes on the shop's answer alone — an ordinary
charter is exactly what this gate has always been. The course argument is
structurally typed rather than the `courses` row so a joined projection, a
form value and a test fixture can each pass their own shape, the same way
`CourseCrewGapCourse` does in src/lib/training/course-ratios.ts.

Every nitrox-request surface reads this — the booking page's gear fields,
the pre-trip "ready" form, and the server actions behind both — so a diver
cannot be shown the box on one and refused on the other, and a hand-posted
`nitrox=on` cannot slip past a hidden checkbox.

## nitroxCardWanted

Whether to ask this diver for a nitrox card they have not been asked for yet.

**The one place this rule is written**, because two surfaces read it and the
answer has to be the same on both: `/ready` renders the card disclosure in
its certification checklist when this is true, and the rental form locks its
"I'd like nitrox" box on the same answer. Were they to drift, the page would
either lock a request with nowhere to file the card that unlocks it, or offer
a card nothing was waiting for.

Two conditions. The shop must be able to fill enriched air on *this*
departure — `nitroxAvailableOn`, so the ask and the request box are gated
alike — and nothing may be on file yet. `onFile` is deliberately "a live card
exists, sighted or not": a card already sitting with the shop is answered,
and asking again is the ask-and-discard failure ADR
20260814-self-declared-cards was written against, where a diver types their
number, saves, and is shown the same empty boxes because the row landed
`pending` rather than `verified`.

This decides what to *ask for*, never what a tank gets. `authorizesNitroxFill`
(src/db/gear/nitrox.ts) reads `verified` and is not this function's business.

## SIZED_RENTAL_KINDS

The pieces of a fit that have a **size to record**, in canonical order.

`regulator`, `dive_computer`, `gopro`, `torch` and `smb` are
deliberately absent: none has a `rental_fit_profiles` size column, so renting
one can never leave a fit half-filled. `boots` has no checkbox of its own — it rides
along with the wetsuit (`src/lib/trips/dive-prep.ts`), so a suit with no shoe size
is as much of a loose end as a suit with no suit size. The `drysuit` is here
since issue 1414 and is the exception among the add-ons: it has a size column, on
its own scale, and the vulcanised boots most rental suits carry need no shoe
size of their own. A suit that takes separate rock boots gets no extra kind
here either — that size rides in the drysuit's own free text, the one size
field with no companion column or packing piece for what it implies, so the
only one whose free text is load-bearing beyond the size itself
(`src/lib/trips/dive-prep.ts`; every size reaches the packing list verbatim).
The `hood` and `gloves` joined it with a free-text size each (H-20261007-hood-glove-sizes): each
by size and thickness ("M, 5 mm" for a hood, "L, 3 mm" for gloves).

Same union `statedSizeItems` in `dive-prep.ts` already speaks, so a surface
can render both through `src/i18n/rental-labels.ts` without a second map.

## RENTAL_FIT_TEXT_LIMITS

How long a rental-fit text field may be, for **every** writer of
`rental_fit_profiles`.

There are two — the staff fit editor and the diver's gear form on
`/ready/[token]` — and `confirmRentalFitSize` is a third door onto one
column.

Written down once because they cannot hold different limits. The
staff fit editor is free text — a neoprene-sock fleet records "ML, rock boot
9" in `drysuit_size`, the one size field with no companion column or packing
piece for what it implies, so the only one whose free text is load-bearing
beyond the size itself (`src/db/schema/`, read by `src/lib/trips/dive-prep.ts`,
which reaches the packing list verbatim like every other size). The
diver's own gear form then **re-submits whatever staff stored**, so a cap
tighter on the diver's side fails `safeParse` and redirects `?error=fit` on
a form where every visible box is right — issue #1062's bug, arrived at from
the other direction.

That was not hypothetical when this was written: `finSize` was 20 here and
40 staff-side, and `weightPreference` 80 against 120, and both are text
inputs that post their pre-filled stored value. HTML `maxlength` does not
constrain a value the visitor never typed, so a staffer recording a
24-character fin size already made that diver's whole gear form unsaveable.

The numbers are the staff side's, because the staff box is the free-text one
and widening the diver's cap loses nothing a staffer could not already type.

**The cap is on the writer, by type.** `src/lib/gear/rental-fit-text.ts` holds
two branded zod strings, `rentalFitSizeText` and
`rentalFitWeightPreferenceText`, and the eight text fields of `RentalFitInput`
(`src/db/gear/rental-fit.ts`) take only those brands, so a boundary schema with
an unbounded size field fails `tsc` at the `recordRentalFit` call. The brands
live beside, not inside, `rentals.ts` because client forms import `rentals.ts`
for `maxLength`, and zod must not ride into their bundle. The general rule
"never refuse a save on an over-long value the submitter did not change" was
declined (#1794): an HTML post cannot tell a retyped value from an unchanged
one without a hidden copy of every stored value.

## sizedRentalKindOfGearKind

The sized fit kind one tracked gear unit answers for, or null when the unit
has no size to learn from.

Most of the register is the second case and stays that way: a torch, a tank
and a reel have no fit, and a **mask** has no size column of its own.
Boots and fins each use their own recorded size. A unit whose kind is not here
simply never produces an evening question.

The **drysuit** is here since issue #1724, and the question that held it out
— whether a register drysuit's recorded size is on the same scale
`drysuit_size` uses — is answered by the register having no per-kind
vocabulary at all: `gear_items.size` is free text for every kind ("M", "10",
"3mm L"), and `listFitAdjustedReturns` compares it to the fit column by
trimmed string equality. A drysuit unit therefore meets its column exactly
as loosely as a BCD unit meets `bcd_size`, and an off-grid string the shop
really wrote ("ML, rock boot 9") survives both fit forms — the diver's select
offers a stored off-grid size back, the staff editor is free
text. A **hood** and **gloves** are here since H-20261007-hood-glove-sizes, on the
same free-text terms. `torch` and `smb` stay out: they carry no size column
for a return to teach.

Takes a plain string rather than importing `GearItemKind`, which keeps this
module free of the register (the gear half of the app is opt-in by presence,
ADR 20260815-minimal-gear-register, and nothing here should make it load).

## rentalFitCompleteness

**A fit is complete when every item the diver rents has the size it needs.**

The old rule was "is there a row?", which called a diver who ticked BCD,
wetsuit and weights and then typed one fin size *complete* — the record read
"Saved" at the counter while three of the four things they'd be handed on the
dock had no size against them. A fit is a size record (glossary — **Rental
fit**), so the question it answers is per item, not per row.

Boots and fins each require their own answer; neither can fill the other’s gap.

`offeredKinds` is the shop's own catalog. A fit predating a shop dropping an
item from what it rents must not nag forever about a size nobody can be
handed; passing the catalog scopes the question to gear the shop still has.
Omit it and every item counts.

`participantType` scopes it to the seat (`rentsKind`, ADR
20261007-participant-types): a snorkeler is asked only for the surface kit,
and a rider, who rents nothing, is never missing a size. Omit it and the
question is the diver's.

This is a *readiness-of-the-record* signal for staff, never a boarding gate:
nothing here refuses anyone a seat or a place on a manifest.
