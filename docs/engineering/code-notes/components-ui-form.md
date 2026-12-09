# `src/components/ui/form.tsx`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## controlSize

**Every text control is 48px**, one height for an input, a select, a search
or a date box, wherever it stands.

A control's type is 16px, because iOS Safari zooms the whole page when a
box under 16px takes focus. So the control can only ever be level with a
button whose label is 16px too, and `buttonClass`'s `md` is that button:
48px with a 16px label. `sm` is 44px with a 14px label and never matches a
control, whatever its height.

There used to be two sizes: `field` at 44px for a control stacked in a
`Field` or alone in a toolbar, and `md` at 48px for one sharing a line with
`md` buttons. Every call site had to know which it was, and the review that
introduced the split found seven rows that had not been moved, none of which
the pixel probe could see. One height makes "one size per
row" hold by construction, and matches the Counter canvas's single 48px
field with 16px type.

`py-2.5` with `min-h-12` leaves a 26px content box, so a native file picker,
which lays its button at the top of the content box, sits centred.

## textareaClassFor

**A textarea that grows with what is in it**, never shorter than `rows`.

Every textarea picked a fixed `rows` for a typical value, so a longer one
scrolled inside its box and its next line showed as a sliver on the bottom
border: the course FAQ answer (1,200 characters in three rows) with a
fourth line's ink 2px above the border at 390 (the pixel probe,
course-edit-save-bar). `field-sizing: content` grows
the box with its text; the minimum keeps the rows it had, so an empty box
reads as the size of answer it asks for.

Pass the same number as the textarea's own `rows`, which is what a browser
without `field-sizing` still draws. `form.test.tsx` refuses a textarea on
`controlClass` itself.

**It grows to a screenful and no further** (`max-h-[60svh]`), then scrolls.
Unbounded, the waiver editor opened on the default release, about 5,700
characters, grew to some 80 lines at 1280 and put Publish a thousand pixels
below where it sat. A minimum taller than the cap wins, as CSS has it.

**It grows down, never across** (`contain-inline-size`). `field-sizing:
content` sizes both axes, so the box's min-content width became its longest
unbroken run: the settings embed snippet's `src="https://…/embed.js">` is
337px with its padding, `Field`'s control column took that width, and at 360
the page ran 13px wider than the phone (the pixel probe, settings-embed). A
URL pasted into any notes box would do the same. Inline-size containment
takes the content out of the width, so the box is its column's width and
only its height follows the text.

## scopedFieldId

`useId()`, made unique against the counter restart that PPR causes.

**The bug this exists for.** With `cacheComponents` on, a client-side
navigation resumes a prerendered static shell and streams the dynamic content
beside it — two render passes, each starting React's server `useId` counter
at 1. So a `Field` in the shell and a `Field` in the resumed body can be
handed the *same* id (`_S_2_`), and `<label for>` then resolves to whichever
comes first in the document. What breaks is only the accessible *name*: a
screen reader announces the two labels concatenated, the DOM looks correct in
a diff and in a screenshot, and no assertion notices.

Measured on 16.3.3 (the latest release; there is no upstream fix to take):
a **hard load** of the manifest at `?checkpoint=after_dive_1` is clean, and
clicking board → trip → Manifest → After dive 1 to the same URL puts seven
duplicate ids in the document — the dive log's "Maximum depth", "Entered the
water", "Exited the water", "Visibility" and "Current" each sharing an id
with a field of the collapsed trip-edit disclosure. That is a divemaster's
dive log at the rail, so it is worth not waiting for.

**The fix, and its limit.** A control's `name` is unique within its form and
stable across both passes, so folding it into the id separates every pair the
two counters can produce — `_S_2_-maxDepthMeters` and `_S_2_-title` cannot
collide however the counters land. It is not a proof: two `Field`s that share
a `name` *and* land on the same counter value would still collide, and a
`Field` whose control has no `name` keeps the bare id. That residue was what
the suite's axe scan caught, failing on any duplicate id; the scan was
removed on 2026-10-24, so nothing automated catches it now.

## Field

A labelled control. Pass the control itself as `children`; the caption goes
through `label`/`hint` so the component keeps ownership of the two-row shape.

Two things happen automatically when `children` is a single control element
(an `<input>`/`<select>`/`<textarea>` — the documented contract):

- **Required marker.** A control rendered with `required` gets a visible
  `*` next to its label. It's `aria-hidden` — the control's own native
  `required` attribute is what a screen reader announces, this is purely
  the sighted cue (docs ADR/forms-and-controls.md: "required unless marked
  optional" would need touching ~150 call sites; auto-detecting from the
  control's own `required` prop needed none).
- **`aria-describedby` wiring.** `description` used to render *inside* the
  `<label>` alongside the control, which folds its whole text into the
  control's accessible *name* (screen readers read hint/description text
  every time the field is announced, not once as a description). `Field`
  now gives the description its own id and clones it onto the control via
  `aria-describedby` (merged with anything the caller already set, e.g. a
  field-specific error id), and moves the caption `<label>` to wrap only
  itself — associated to the control by `htmlFor`/`id`, not by nesting the
  description inside it. A caller-supplied `htmlFor`/matching child `id`
  is preserved as-is; otherwise `Field` mints one with `useId()`.

**The minted id is scoped, and then checked.** Issue #1022 reported two
`Field`s sharing one `useId()` value under `cacheComponents`, which makes a
screen reader announce a name built from both labels while the DOM, the
screenshots and every existing assertion stay correct. It is real, and it
needs a **client-side navigation** to show up — a hard load of the same URL
is clean, which is why a sweep of 229 hard-loaded renders found nothing.
`scopedFieldId` below is the fix and carries the measurement. The suite's
axe scan, which failed on any duplicate DOM id, was the net under it until it
was removed on 2026-10-24; there is none now. axe could not do that itself: it dropped
`duplicate-id`/`duplicate-id-active` in 4.9 and the surviving
`duplicate-id-aria` never fires on a plain `<label for>`.

A `children` that isn't a single element (rare — the documented contract is
"pass the control itself") falls back to the original wrap-everything
shape, so nothing breaks; it just doesn't get the two behaviors above.

**`min-w-0`, on both branches.** A grid item's `min-width` is `auto`, which
is the item's own *content* minimum — so a control whose intrinsic minimum
is wider than its track pushes the field past it rather than shrinking, and
`w-full` on the control then measures the widened field. `input[type=date]`
is exactly that control on iOS Safari, where the rendered date is drawn by
the platform at a width nothing in this stylesheet sets: on the date-request
form it made the two date boxes visibly wider than the name, email, phone
and party boxes stacked directly above them, because
the dates sit in their own nested `FieldGrid` and so had a track of their own
to stretch. Tailwind's `grid-cols-*` tracks are already `minmax(0, 1fr)`;
this is the other half of that, and it belongs here rather than at a call
site because every grid of fields in the app wants it.

## ChoiceRow

**A checkbox or radio with its words beside it** — a waiver's agreement, a
readiness answer, a publish choice.

The label is the whole row, so the words are part of the target, and the
row is never under 44px (principles §2): a one-line row centres its line in
that height (`content-center`) and a longer one grows. Label rows had no
such floor, and the ready page's answers were 20px targets (K-13). Every
native input prop passes through to the box, `ref` and `aria-*` included.

`outdent="block-end"` is the button's `outdent` for a row that ends a
padded box. A one-line row is its line centred in 44px, so half the spare
height sits under its words where nobody sees it, and last in a card it adds
to the padding: the waiver's signer card read 30px above its heading and
37px under "…agree to it." (K-493). A plain negative margin would be wrong
the moment the words wrap and there is no spare height to give back (a
phone, Spanish), so that half becomes padding under the words,
`(44px − 1lh) / 2`, handed back as an equal negative margin, with the words
at the end of the box: one line lands where centring put it, several stand
where they did, and the box's layout ends at the last line either way, its
target still 44px. Only while the row is its box's last child — a refusal
rendered under it takes the room back.

## StickyFormActions

**The submit row of a form longer than a screen, pinned to the bottom edge.**

`FieldActions` below is right for a form you can see all of. This one is for
the ones you cannot: the course editor runs to **4,002 px** at desktop
width across nine sections, and its only Save sat at the very bottom — so
fixing a typo in the subhead at y≈300 meant scrolling 3,700 px to commit it,
and a writer who did not know that was there had no way to tell the form
from a page.

`sticky`, not `fixed`: it belongs to the form, so it rides the bottom of the
viewport while the form is on screen and settles into place at the end of
it. A fixed bar would hang over every other page's footer too. It sat at
`--dock-clearance` for as long as the staff shell had a phone dock under it;
nothing owns the bottom edge now, so it rides the edge itself (ADR
20260919-one-idea, slice 23b).

The negative margins let it span the full width of a padded container while
its own padding keeps the buttons where the fields are. They are spelled for
the one container it sits in: `<main className="… px-4 sm:px-6">` below
`lg`, where the bar bleeds to the screen's edges, and from `lg` the editor
rail grid's form cell, which has no padding, where the bar is exactly the
form's column. It used to bleed `sm:-mx-5` for a `px-5` card nobody put it
in: at 1280 its rule ran 408–1147 against a column of 428–1127, 20px into
the rail's gutter, and from 640 to 1023 it stopped 4px short of both screen
edges (the pixel probe, course-edit and dive-site-edit). A caller in some
other container needs its own bleed, not this one.

Reach for it when a form is taller than a phone screen with content still
to come — a two-field panel wearing one is a bar hovering over nothing.

`data-sticky-actions` is what `globals.css` pads the viewport's bottom by
(`html:has([data-sticky-actions])`), so a field focus or a fragment jump
lands above the bar rather than under it. The padding is the bar's own
measured height, which `StickyActionsInset` keeps in `--sticky-actions-h`:
the row wraps to two lines when the note beside Save is long, and a fixed
one-row inset then left a focused field half under it.

## FormStatus

How a form says what happened, **where the form is**.

A `?notice=` banner under the `<h1>` can be far from the action on a long
page, or scrolled off screen after a redirect.

`FormStatus` sends every refusal (`ErrorToast`) and success (`Toast`) to a toast; only a neutral note stays beside the form.

- a **form-level** refusal renders here, adjacent to the submit control;
- a successful submission uses the shared, auto-dismissing `Toast`;
- a **field-level** refusal renders on the field, via `Field`'s `error` prop;
- the page-level banner is left for things that are genuinely about the page
  rather than about one form — a permission refusal that bounced the staffer
  here from somewhere else, say.

`role` follows the shared tone→role rule (`noticeRole`): a refusal is an
`alert`, a confirmation is a `status`. Nothing renders when there is no
message, so a form's action row keeps its exact resting layout.

**The mark centres on the first line.** It sits in a box one line tall
(`h-lh`), centred, beside the message at `items-start`. `items-baseline`
put it 2px high: an inline SVG's baseline is its own bottom edge, so the
glyph stood on the text's baseline instead of on the line's middle (the
pixel probe, `trip-guests-refusal-card`: ink 806–819 against caps 810–820).

## PriceField

A price box in the shop's currency, prefilled from stored minor units. An
empty box means unpriced — the one price-entry pattern every form uses, so a
shop never sees `type="number"` inputs in one place and free-text decimals
in another.

Everything currency-dependent here is derived, never assumed: the symbol is
the currency's own rather than a literal `$`, the prefill divides by
the currency's minor unit rather than 100, and `step` follows the currency's
decimal places — a zero-decimal currency like JPY gets whole-number entry,
because `step="0.01"` would invite ¥1,234.56, which does not exist.

`currency` and `locale` are both required rather than defaulted. A defaulted
currency is exactly how a page silently keeps charging dollars after the shop
switched (ADR 20260731-shop-currency), and a defaulted locale is the hard-coded
formatting `pnpm check:locale` exists to keep out — the caller has the
negotiated one in hand either way.

**The symbol is in the box, once.** A money box settles to a label that
already carries it ("$45"), and an empty one shows it as its placeholder.
A prefix beside the box used to print it a second time ("$ $45") and push
the box 17px right of its caption, where every other control starts on its
own (the pixel probe, settings-payments at 1280).
