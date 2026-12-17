# `src/components/ui/button.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## DISABLED

What a disabled state *means*, which is two different things this app renders
identically until asked not to.

The default is "you cannot do this" — a form that is not ready, an action
this staffer lacks the role for. `busy` is "this is happening": the control
disabled itself for the moment its own submit is in flight, which is every
`SubmitButton` and every roll-call target. A wait cursor says that; a
not-allowed cursor says the opposite, and on the boat surfaces it read as
"the tap was refused" at precisely the moment it had been accepted.

They are two spellings of one property rather than a `className` addition
because two utilities for one property resolve by stylesheet order, not by
the order you wrote them — the same reason `flush` exists (see below).

Both retain 70% opacity: the public schedule's disabled decrement fell to
4.397:1 at 60%, so unavailability must not make its label hard to read.
Cursor and native disabled semantics still distinguish unavailable and busy.

Each is said twice: for the control itself, and for a `<label>` wearing
`buttonClass` round the input it stands in for — a weekday chip round its
hidden checkbox. A label is never `:disabled`; the input inside it is,
whether by its own attribute or a `<fieldset disabled>` above, so the
label reads it with `has-[input:disabled]:`. Only a label holds an input:
a `<button>` or an `<a>` cannot, so nothing else is touched.

## variants

**Every box carries the same 1px border, transparent where the variant is a
fill.** `primary` and `danger-solid` had none while `secondary` and `danger`
did, so a filled button stood 2px narrower than a bordered one with the same
label (182px against 180px on the calendar settings), and a toggle that swaps
the two — the pre-departure checklist, the offline counter's "Check in" /
"Checked in" — moved its label 1px sideways. The fill still paints under a
transparent border (`background-clip` is `border-box`), edge to edge.

**The quiet variants carry it too, transparent at rest and under the hover
wash.** The gear return's "Service concern" is `ghost` until it is opened
and `secondary` once it is, and it moved its label 1px and grew its box 2px
as the note opened; the team card's Disable (`danger-ghost`) and Enable
(`secondary`) are one control either side of a submit. `link` and
`bare` swap with nothing bordered and are left as they are. A flush quiet
button takes the pixel back from its padding (`FLUSH_HOVER_FILL`), so its
label still sits on the column it is flushed to.

**Every hover is `not-disabled:not-has-[input:disabled]:hover:`.** Tailwind
v4's `hover:` still matches a disabled button, and `DISABLED` above only
dims it, so "Every day" inside `RepeatFields`'s `<fieldset disabled>` took
its fill under the pointer. The weekday chips beside it are labels round a
hidden checkbox, never `:disabled` themselves, so the guard also asks
whether the input a label stands in for is (see `DISABLED`). Not
`enabled:`: an `<a>` styled here is never `:enabled`, and a link would
lose its hover altogether. Biome rule `buttonClassOverride` refuses a bare
`hover:` at a call site.

**A quiet hover is a wash of the ink, not a surface.** `secondary` and
`ghost` hovered to `bg-surface-sunken`, which is also the ground of every
sunken card and board, so on one the hover painted the card's own colour
(#ececf1 on #ececf1 on the recap's plan and the schedule builder).
`bg-foreground/8` is a step off whatever the button stands on — #ededed on
white, as the sunken fill was, and a visible step on the sunken ground too.

## tapTargetLineClass

**The 20px line a 44px link stands on**, for a `text-sm` link with a line of
its own: the last line of a card, the "All courses" beside a section's
heading.

The link's floor is 44px around a 20px line, and as its own line that box
*is* the flow, 12px of it nobody sees above the words and 12px below. Last
in a card, the half below added to the card's padding: the storefront's
"Right now" card measured 16px over its icon and 32px under "Follow", the
season card 19px over its eyebrow and 30px under its link (pixel-craft
K-185). Beside a heading, the box would stand the header row 44px tall and
push the heading down 7px (K-237).

So the link stands on a block exactly its words' line box, which centres it:
the words land where a plain line's would, the flow is 20px, and the target
reaches 12px either way into space nothing else uses. A negative margin on
the inline-flex link itself would not give the line back, for the reason
`EYEBROW_TAP_WRAPPER` (`ShopPageHeader.tsx`) records. Not
`outdent`, which returns only the half below and leaves the 12px above the
words in the flow.

**Centred, it needs 17px free of ink above and below its words**: the box's
12px and the focus ring's 5px (3px at a 2px offset). The ring is drawn
outside the box, and drawn inside it would cross a flush link's first and
last letters. So a line after a line of text opens with `mt-4`: 16px, and
the text line's empty bottom pixel under its descenders is the 17th. With
`mt-2` the ring's top band ran 6 to 9px up inside the line above, through
the x-height of "around 6:00 PM." over "Follow", and the target covered
that line's bottom 4px (pixel-craft K-185, K-219). A card the line ends
needs 17px of padding under it: `max-sm:pb-5` on a `SectionCard`, whose
phone padding is 16px, or the ring lies 1px on the border. Beside a heading
on an `items-baseline` row the heading's 28px line takes part of each half,
and the row's `mt-4` to what follows holds the rest.

This is not `EYEBROW_TAP_WRAPPER`'s trade. That line stands its box on its
bottom edge (`items-end`), with all the spare height above, because centred
its ring ran through the page title 8px under it (K-395).

Only for a link set in `text-sm` (`buttonClass`'s `sm`, or
`tapTargetLinkClass` with `text-sm`); the line is that size's 20px.

## FLUSH_HOVER_FILL

**`flush` on a variant whose hover paints a fill keeps room around the label.**

Dropping the padding only works for a variant that paints nothing of its own
around its words — `link`, whose hover is an underline, and `bare`, which
paints nothing at all. On `ghost` and `danger-ghost` the hover tint is the
button's box, so `px-0` pressed it against the words: the pixel probe
measured `danger-ghost`'s hover tint at 0px either side of "Delete Morgan
Vale" on every diver record, and of a gear unit's "Delete".

So a flush ghost keeps 8px of room and hands the same 8px back as a
negative margin: the label sits exactly where a padless one would — which
is all `flush` promises — and the tint reaches 8px past it on each side.
The room is the quiet box's transparent 1px border (see `variants`) and 7px
of padding; 8px of padding inside that border stood the label 1px off its
column.
8px, not the size's own padding, so the tint and the 5px focus ring around
it stay inside a phone's 16px gutter. It is the room `ledger.tsx` gives a
row's fill, and for the same reason.

`flush` is the one sideways outdent: `buttonClassOverride` refuses a negative inline
margin written into a `buttonClass` call, where `-ml-3`, `-mr-4` and `-ms-2`
each cancelled one side of one size by hand, and on the element wrapping a
quiet button, where a `-mx-3` row did the same for the whole row. Two things
stay the call site's to decide. A flush control has given up the padding
that spaced it from its neighbours, so the row's gap takes that room back —
12px more beside a padded neighbour (the staff credentials' review and
Remove), 24px more between two flush ones — or its fill ends where the next
box begins. And a flush fill
reaches 8px out and its ring 13px, so a box with less than 13px between the
label and its edge — an `overflow-hidden` card, which cuts the ring, or a
bordered or sunken box, which the ring would cross — draws the ring inside
(`focus-visible:focus-ring-inset`) or gains the padding (the FAQ editor's
cards, `p-4`).

## ButtonOutdent

**`outdent` is `flush`'s vertical twin, for a quiet button that ends a padded
box.** A `ghost` `sm` is a 44px box around a 20px line, so 12px of box sits
under its word that nobody sees; last in a card, that box adds to the card's
padding, and the card reads bottom-heavy — the team card measured 21px above
the name and 33px under "Disable", the safety checklist at 390 16px against
28px (pixel probe). `block-end` gives the unseen half back as a
negative bottom margin, so the target stays whole while that half sits in
the padding; `block-end-phone` does it below `sm` only, for a button that
drops to a line of its own there (`ListItemActions`); `block-end-wide` does
it from `sm` up only, for a button that ends its box beside words there and
stacks over words below `sm`, where its unseen half would lie over them and
take their taps (the waiver's "Save and finish later", K-493).

`align-bottom` rides with it: a button in a `<form>` is an inline box on the
form's line, and the line's strut would keep a pixel of the height the
margin gave back. Aligned to the line's bottom, the line is the margin box.

The box then ends `padding − 12px` from the container's edge (`− 16px` on
the 56px sizes). The outset ring reaches 5px past the box, so a container
with under 17px of padding draws the ring inside
(`focus-visible:focus-ring-inset`) — the team card's 16px left the box 4px
above a `divide-y` rule in a list that clips — or gains the padding, as the
safety checklist's rows do below `sm` (20px, the box 8px clear of the border
and its hover fill with it).

Only on a variant that paints nothing at rest — a bordered box's end is its
border, not its word — and never where the button shares its line with a
visible box: centred in a row, the pulled-up margin would lift it 6px. Beside
words, the row lines them up by their baseline (`items-baseline`), which a
margin cannot move.
