# `src/db/schema/gear.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## divesDry

**The diver is in a drysuit** — their own or one of ours
(H-20260916-rental-fit-describe-shop). The one fact on this row about what the diver
*wears* rather
than what the shop hands over, and the one the drysuit's safety signals
key on: the in-water weight check (`weightPreference` is a wetsuit
answer, short by the two to four kilos a drysuit adds, and short is the
direction that cannot hold a safety stop), fins sized up over the
drysuit boot, and the drysuit-card advisory (`src/lib/safety/drysuit-card.ts`).
`rents_drysuit` used to stand in for it, which left every diver in their
own suit — most drysuit divers — with a wetsuit number on the rail, fins
packed to the bare foot and no advisory at all.

A standing answer, not a per-trip one: the diver who dives dry in winter
and wet in summer will sometimes be wrong for one trip, which is the cost
H-20260916-rental-fit-describe-shop accepted. Every fit form asks it as one choice with the wetsuit
columns (`SuitChoice`, `src/lib/gear/rentals.ts`), so a stated fit always
carries an answer; `false` on a row nobody has stated is the same
"claims nothing" every `rents_*` column defaults to.

The two checks below hold the suit columns to one suit: a
rented drysuit is a dry diver, and a dry diver is not renting a wetsuit.
`recordRentalFit` resolves a post that asks for both before it reaches them.

## fitStatedAt

When a **fit** was last stated — by the diver's own gear form or by staff
editing it. Null means this row exists for something other than a fit.

There is exactly one such something today, and it is why this column
exists: since issue 627 the diver's free-text note ("titanium hip, I run
heavy") is its own question on `/ready`, saved by `recordRentalFitNote`,
which will create this row for a diver who has never touched the gear
form. `rentalFitLine` and the prep checklist read a null here as "no fit
recorded", exactly as they already read a missing row.

**This used to be the only thing standing between a note and a six-piece
packing line.** Five of the eleven `rents_*` columns above defaulted to
`true` (the core kit), so a diver who had only left the crew a note would
otherwise have appeared on the boat's packing list renting a BCD, a
regulator, a wetsuit, a mask, fins and weights — no sizes, nobody having
asked for any of them. Issue #1755 put a second defence under that, every
creating writer laying `NOTHING_RENTED` (src/lib/gear/rentals.ts) beneath its
insert; issue #1793 removed the hazard instead, and the five columns
default to `false` like the other six.

The discriminator still earns its keep, and always did for a reason
beyond the defaults: it is what separates a note from a fit for every
reader, and no amount of explicit `false` makes a row with no answers
into an answer.

## fitConfirmedAt

**A staffer kept this fit after a trip** — recall, never inference (ADR
20260904-reef-all-the-way-down).

Distinct from `fit_stated_at` above, and the distinction is the whole
point: that column means *a fit was stated*, by the diver on their own
form or by staff typing what the diver said. These three mean *somebody
watched a unit come back in a different size and said keep it*. D14's
boundary is that the app learns only from a staff-confirmed outcome, so a
fact that ages naturally is the honest shape rather than a confidence
score nobody calibrated.

Written only by `confirmRentalFitSize` (src/db/gear/rental-fit.ts), which the
evening's one-tap "Keep it" calls; a diver's own save never touches any
of the three. Their absence is the ordinary state — most rows — and it
gates nothing: an unconfirmed fit is still the fit. The diver-facing
sentence renders nothing without all three, so this can never become
"somebody kept your fit".

Modelled on the `needs_staff_fit_*` trio above and, like it, carries no
check constraint tying the three together: `fit_confirmed_by` is nulled
when a staffer is anonymized, and that must age the sentence out rather
than break the row.
