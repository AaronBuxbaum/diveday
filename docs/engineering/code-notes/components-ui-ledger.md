# `src/components/ui/ledger.tsx`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## LedgerRow

A hairline row on the page background — the ledger's only row shape.

The hairline is `border-t` plus a `last:border-b`, so a group closes itself
without any row having to know it is last.

**Unless its list leaves the close to what follows** (`closed={false}`,
pixel-craft class 6). The close is right on the page ground and wrong where
a rule already follows: inside a card, whose edge is the close (Today's
station rows), or above a block that opens with its own rule (the counter's
walk-in door, the public trip's pitch door) — there it drew two parallel
hairlines with nothing between them. It is the list's decision, passed to
each of its rows; only the last one draws anything different.

**A door draws its own chevron.** A row with an `href` ends in the shared
door glyph (`DoorChevron`), after whatever `trailing` carries, so the affordance
that says "this row opens" is one decision rather than one per surface.
Before this it was drawn by hand on nine surfaces and left off on five —
the orders ledger, the promo ledger, the reports ledger, the course roster
and the departure picker were doors with nothing on them saying so, while
the diver roster tucked its chevron inside the row's own content where the
phone layout dropped it to a second line. A caller never renders the glyph
in `trailing`; the primitive already did.

**`stacked` is the phone reading of a row that carries a whole sentence**
(the cross-page phone contract is ADR 20260830-responsive-surface-consistency).
(ADR 20260827-clearwater-surface-language; the `TodayPhone` artboard draws
it). One line holds the kind and the fix, and the sentence takes the full
width beneath them — because at 390px a kind word, a sentence and a named
fix on one line leave the sentence about 80px to wrap in, which is where the
day spine's desk rows first ran six lines deep. Every class it adds is a
`max-sm:` one, so from `sm` up an opted-in row is byte-for-byte the row it
always was.

**Its lines sit evenly between the rules** (pixel-craft class 5). Wrapped,
the row's `gap-3` became a 12px gap between its lines, and a 44px fix set
the first line's height with the 20px kind word centred in it: the staffing
week's "Needs crew" rows sat 7px low, 24px of air over the kind and 10px
under the last line. The lines are 4px apart (`max-sm:gap-y-1`), and beside
a kind the fix overhangs the kind's line by 4px a side (`max-sm:-my-1`),
which is all the room that line has: the row's 8px inset above it, the 4px
line gap below. A 12px overhang let the word alone set the line, but put an
"Assign" 3px over the row's top rule, its ring across the row above, and a
48px Send 8px into the sentence under it; an uneven one (8 above, 4 below)
moves the control's centre 2px off the kind word's and sits a bordered
control on the rule. The target is still 44px. The row's own 8px inset is
the room above the first line and below the last.

**What the control still takes over the kind, the row gives back under its
last line** (`KIND_LINE_FIX_ROOM`). Overhanging 4px a side, a 44px fix still
makes the kind's line 36px, and the 20px word centred in it stands 8px lower
than it would alone: "Needs crew" kept 20px of air over the kind and 10px
under the last line, 5px low. Those 8px are mirrored under the last line, so
the air is 20 over 18, the 2px every ledger row keeps between a cap top and
a baseline. Only when the fix holds a control (`:has(a, button)`): a fix
that is a fact — a date, "3 spots left" — is a 20px line in the kind's own
line and takes nothing back.

**A stacked row with no kind leads with its content.** The artboard's first
line is *the kind and the fix*; a row that names no kind has nothing to put
on the left of that line, and the first reading of this rule gave the
dive-site library and the course roster a first line holding only a
right-aligned chevron (or "Schedule · Hide") floating above the row's own
name — an affordance detached from the thing it opened, on every row, down
the whole page. So without a kind the content and the door's chevron take
the first line and `trailing` drops beneath them, end-aligned, where the
eye reads it as the row's second line rather than its heading. It is opt-in rather than the default because a row whose content
is a name and a state (the counter's queue, the gear register) reads better
on one line at every width, and changing those would be restyling surfaces
this decision has not reached yet.

**Every row keeps room around its words** (`FILL_ROOM`, above): a door's
fill sits 8px outside the column on each side, and every row's hairlines
do, door or not, so no two lists on a page draw their rules at two lengths.
The words stay on the column. A child that paints the row's whole box — the
counter's one-tap button — takes the room back with `-mx-2` and keeps it as
its own `px-2`, so its fill spans rule to rule like a door's; beside a
`trailing` act it takes back only the start side, and the row's `gap-3` is
the room at its end. A call site
never sets the row's horizontal margin or padding; `ledger.test.tsx` sweeps
for it.

**Its vertical inset is its own too** (`pad`, `ROW_PAD` above), and the same
sweep refuses a `py-*` at a call site. The trailing slot overhangs it
(`-my-2`): the inset is room around the *words*, and a 44px control laid in
it would make every row with a Send or an Assign 60px instead of 52.

## Prefetch

The measurements behind the ledger row's stretched link keeping the default prefetch.

**Prefetch: on, and the question is now closed (#1447, re-measured
2026-09-16).** The comment here used to carry 2026-09-07 figures and
an admission that they were stale. They were: what made a prefetch
expensive was the six awaits the staff layout held above
`{children}` — session, shop row, locale, `countBlockedDiversNextBoatDay` —
which #1446 moved into `ShopChrome`, beside `{children}` behind a
`<Suspense>`, on 2026-09-08 (ADR 20260804-instant-navigation).

Re-taken on the same surface, the seeded demo shop's diver roster,
against a production build:

| | 2026-09-07 | 2026-09-16 |
| --- | --- | --- |
| rows visible | 10 | 20 |
| rows prefetched | every one | **4** |
| distinct prefetch targets | 16 | **8** |
| opening a row | 83-103ms | **73-98ms** |

Two things changed and both point the same way. `next build` now
reports `/shop/[shopSlug]/divers/[personId]` as **◐ Partial
Prerender** — "prerendered as static HTML with dynamic
server-streamed content" — so a prefetch pulls that shell rather
than the ten-query authenticated render the old note was counting.
And Next no longer fetches one per visible row: four of twenty, on
a roster twice as long as the one measured before.

What did *not* change is the double issue — every target is still
requested exactly twice, which is what a zero dynamic stale time
looks like from outside. Sixteen requests over eight targets, where
it used to be thirty-two over sixteen. Halved without touching this
line, which is what issue #1447 predicted its option 1 would do.

So: nothing to change here, and the trade the issue asked the owner
to weigh no longer exists. Two things still not to reach for if the
numbers ever move again: `prefetch={true}`, which is the *per-link*
prefetch and so the same problem with more work; and a `"use client"`
boundary here for `router.prefetch` on pointer-enter/focus — Next's
own guide names it for this shape, but 34 render trees would follow
it to the client, and if it is ever taken it wraps this `<Link>`
alone.
