# `src/lib/trips/dive-prep.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## inDrysuit

**The diver is in a drysuit**, whoever owns it (H-20260916-rental-fit-describe-shop).

`divesDry` is the diver's own answer about what they wear, and the writer
holds `rents_drysuit` to it (a rented drysuit is a dry diver — a check
constraint on `rental_fit_profiles`). Reading both here is for a fit built
by hand: a suit we hand over is a suit they are in, whatever the other
flag says, and over-reading is the safe direction for a weight check.

It drives **the weights line** and **the fins line**. `weightPreference`
is a wetsuit answer and a drysuit needs two to four kilos more, so the
lead is settled in the water. And every drysuit diver has a boot on, a
rented suit's vulcanised one or their own, two to three fin sizes bigger
than the bare foot, so the fins are sized up over it. Both used to key on
whether the shop was renting a suit — so a diver in their own drysuit,
most drysuit divers, had their wetsuit number printed as one to pack to
and fins packed to their bare foot, and so did a
diver whose shop had since dropped drysuits from its catalog. The catalog
says what the shop hands over; it says nothing about what the diver wears.

The drysuit piece itself stays when the catalog drops it, marked
`notOffered`, so the packer still meets the contradiction on the surface
where gear is reasoned about.

## weights

Weights: a piece that records a value but has no stock *size* to be short
of, so the H-20260724-initial-gear-policy-sizing flag leaves it alone. Lead is bulk stock in 2 lb
increments — a shop is never "out of 12 lb" — and usual weighting is the
most safety-relevant number in the fit. Under-weighting is a diver who
can't hold a safety stop; over-weighting is an over-inflated BCD and a bad
ascent. Blanking it because there's no L BCD trades a real number for
nothing, and "bring a range in their band" is meaningless applied to lead.

**Unless they are in a drysuit** — `inDrysuit`, theirs or ours, whatever
the shop's catalog says. `weightPreference` is one free-text
answer to a question both fit forms ask against a wetsuit ("Usually 12 lb
with 3 mm suit" in staff/divers.json, "e.g. 16 lb with a 3 mm suit" in
diver.json), so on a drysuit it is short by the two to four kilos the suit
and its undergarment add — short, which is the direction that cannot hold
a safety stop on a near-empty tank in a suit the diver cannot fully vent.
Nothing here knows their undergarment, so the number is neither corrected
nor quietly packed to: the line says the weighting is settled in the
water, and the stated answer stays where it was written, on the diver
profile. Blanking it here rather than at the packing table is deliberate —
`rentalFitLine` feeds the roll call, the offline manifest and the roster
from these same pieces, and the rail is the last place a wetsuit number
should appear beside "Drysuit ML". `rentalFitLine` carries the flag there
too, so the blank reads as a check rather than as nobody having asked.
