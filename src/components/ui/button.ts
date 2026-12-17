/**
 * Canonical classes for buttons and button-shaped links.
 *
 * Every variant is `inline-flex items-center justify-center`. That is not
 * decoration: our touch targets set a `min-h-*` floor, and a plain block or
 * inline box leaves the label sitting at the top of that taller box instead of
 * centered in it. Use this instead of hand-written class strings so centering is
 * structural rather than remembered. See docs/design/forms-and-controls.md.
 */

/**
 * Type scale lives on the sizes, not here. Two competing font-size utilities in
 * one class list resolve by stylesheet order, not by the order you wrote them,
 * so a `text-base` passed through `className` cannot reliably beat a `text-sm`
 * baked in here. Keeping exactly one of each means nothing has to fight.
 */
/**
 * **Label colour lives on the variants, for the same reason, and a `text-<color>`
 * passed through `className` is silently inert.**
 *
 * This one had actually happened: thirty-one call sites passed a
 * `text-foreground` through `className` to the `secondary` variant, plainly
 * meaning "a bordered surface button whose label is body text, not link blue",
 * and every one of them rendered primary anyway. Two `text-<color>` utilities
 * are two declarations of one property, so the winner is whichever Tailwind
 * emitted last — and **Tailwind v4 emits colour utilities in alphabetical order
 * by token name**, independent of the order the tokens are declared in
 * `@theme`. Verified by compiling `src/app/globals.css` through this repo's own
 * `@tailwindcss/postcss` and reading the byte offsets of the emitted rules:
 * `.text-danger` < `.text-foreground` < `.text-info` < `.text-muted` <
 * `.text-primary` < `.text-success`. So `text-primary` beats both
 * `text-foreground` and `text-muted`, and reordering `@theme` would not change
 * it — the only fix is not to have two.
 *
 * The resolution: `secondary` now *is* `text-foreground` (see the variant), and
 * lint rule `buttonClassOverride` fails if any `text-<color>` reappears in a
 * `className` handed to `buttonClass`. If a button needs a label colour no
 * variant offers, add a variant — the same answer `flush` gave for padding.
 * Never Tailwind's `!` suffix: that papers over one instance of a rule this file
 * solves structurally, and leaves the next override just as silently inert.
 */
/**
 * `cursor-pointer` is on the base, not on call sites. Tailwind v4's Preflight
 * dropped the v3 rule that gave `button` a pointer cursor, so every
 * `<button>` in the app has been rendering the default arrow — invisible in a
 * screenshot, and exactly the "is this even clickable?" hesitation an icon-only
 * control can least afford (found on the course roster's eye toggle). Links
 * already get it from the browser; putting it here is what makes buttons and
 * button-shaped links behave alike. `disabled:cursor-not-allowed` still wins on
 * a disabled button — its variant selector carries the higher specificity.
 */
/**
 * **`pressable` is the press, and it replaces what this line used to spell
 * out** (ADR 20260907-nothing-from-nowhere, decision 2). The base carried
 * `transition-[color,background-color,border-color,transform] ease-out-soft
 * active:scale-[0.98]`: a 2% shrink eased over the default 200ms, which a
 * 90ms tap on a wet dock never reaches — the finger is gone before the
 * transition is a quarter through, so the control answered a press nobody
 * saw. The class sinks it in the frame the finger lands and springs it back
 * over `--motion-quick`, and carries the same three colour transitions this
 * string used to name.
 */
/**
 * **`text-center` is the other half of `justify-center`.** That centres the
 * label's box; a label that wraps fills the box, and its lines fell back to
 * start alignment — "One flat $99 per location / month. See the full list" on
 * /about at 390 started 17px inside the left border and ended 43px inside the
 * right (pixel probe). Tailwind emits `text-center` before
 * `text-start` and `text-left`, so a row-shaped button that passes one of those
 * through `className` (the pre-departure checklist, the offline counter) still
 * aligns to the start.
 */
const base =
  "inline-flex min-h-11 cursor-pointer items-center justify-center gap-1 text-center pressable";

/**
 * **A flush link reads as text, so its lines start where its first did.** A
 * flush `link` lines up with the prose beside it; centred, a label that wrapped
 * at 390 ("On the board …" on Requests) set its second line in the middle,
 * indented under nothing (layer 7).
 */
const flushLinkBase =
  "inline-flex min-h-11 cursor-pointer items-center justify-start gap-1 text-start pressable";

/**
 * **The corner is an option, not something a caller passes through
 * `className`**, for the reason the type scale and `flush` give: two radius
 * utilities resolve by stylesheet order, and Tailwind emits `.rounded-full`
 * before `.rounded-lg`. The corner lived in the base as `rounded-lg`, so four
 * call sites that asked for `rounded-full` — the roll-call mark, the schedule
 * builder's weekday chips and "Every day", the public trip's floating Book —
 * all drew 12px corners and rounded-square focus rings (pixel probe). `rounded` is the control rung
 * every button takes; `pill` is
 * the one other shape the app draws. `buttonClassOverride` refuses a radius at a
 * call site.
 */
const SHAPES = { rounded: "rounded-lg", pill: "rounded-full" } as const;

/** The two corners, for a pending face that stands in for a control (`ui/pending.tsx`). */
export const BUTTON_RADIUS = SHAPES;

export type ButtonShape = keyof typeof SHAPES;

/** The sizes that are a circle by definition, whatever `shape` says: the roll-call mark. */
const CIRCLES: ReadonlySet<ButtonSize> = new Set(["mark"]);

/**
 * What a disabled state *means*, which is two different things this app renders
 * identically until asked not to.
 *
 * Why, at length: `docs/engineering/code-notes/components-ui-button.md`, "DISABLED".
 */
const DISABLED = {
  default:
    "disabled:cursor-not-allowed disabled:opacity-70 has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-70",
  busy: "disabled:cursor-wait disabled:opacity-70 has-[input:disabled]:cursor-wait has-[input:disabled]:opacity-70",
} as const;

/** `secondary`'s face without its edge, so `edge` (see `EDGES`) can swap the one for another. */
const SECONDARY_FACE =
  "bg-surface text-foreground not-disabled:not-has-[input:disabled]:hover:bg-foreground/8";

/**
 * **Every box carries the same 1px border, transparent where the variant is a
 * fill.** `primary` and `danger-solid` had none while `secondary` and `danger`
 * did, so a filled button stood 2px narrower than a bordered one with the same
 * label (182px against 180px on the calendar settings), and a toggle that swaps
 * the two — the pre-departure checklist, the offline counter's "Check in" /
 * "Checked in" — moved its label 1px sideways. The fill still paints under a
 * transparent border (`background-clip` is `border-box`), edge to edge.
 *
 * Why, at length: `docs/engineering/code-notes/components-ui-button.md`, "variants".
 */
const variants = {
  primary:
    "border border-transparent bg-primary text-primary-foreground not-disabled:not-has-[input:disabled]:hover:bg-primary-hover",
  /**
   * The demoted-but-real action: a bordered surface box whose label is **body
   * text**, not link blue.
   *
   * It carried `text-primary` until thirty-one call sites had each written
   * `className: "text-foreground"` to cancel it — inertly, see the note above.
   * By this file's own rule ("if you find yourself cancelling a variant's own
   * styles, the variant is wrong"), thirty-one cancellations is the variant
   * being wrong, not thirty-one mistakes. It is also what
   * docs/design/forms-and-controls.md already asks of `secondary`: a settings
   * hub's nine Saves demote to it "without the shout", and a teal label is part
   * of the shout. `link` remains the primary-toned text affordance, so the two
   * variants no longer say the same thing in colour. Contrast improves either
   * way (light 5.36 -> 15.02, dark 9.05 -> 14.48 on `bg-surface`).
   */
  secondary: `border border-border ${SECONDARY_FACE}`,
  /**
   * **`secondary` for the public pages: the same box, with the border that
   * holds 3:1 against the ground** (`--border-strong`, the form controls'
   * edge). The marketing pages had each chosen it by hand through
   * `className`, eight call sites, while the header's CTA kept the staff
   * hairline and a `font-semibold` of its own — one button drawn with two
   * borders and two weights on the same screen (pixel probe).
   * Staff surfaces keep `secondary`'s hairline, which sits on a card rather
   * than on the page's ground.
   */
  outline:
    "border border-border-strong bg-surface text-foreground not-disabled:not-has-[input:disabled]:hover:bg-foreground/8",
  ghost:
    "border border-transparent text-muted not-disabled:not-has-[input:disabled]:hover:bg-foreground/8 not-disabled:not-has-[input:disabled]:hover:text-foreground",
  danger:
    "border border-danger/40 text-danger not-disabled:not-has-[input:disabled]:hover:bg-danger-tint",
  /**
   * A destructive choice sitting among quiet siblings — a disclosed action
   * list's "Remove" next to ghost-weight items. The bordered `danger` shouts
   * inside a small menu; this keeps the warning hue without the box.
   */
  "danger-ghost":
    "border border-transparent text-danger not-disabled:not-has-[input:disabled]:hover:bg-danger-tint",
  "danger-solid":
    "border border-transparent bg-danger text-primary-foreground not-disabled:not-has-[input:disabled]:hover:bg-danger/90",
  /** Reads as inline text, but still claims a full touch target. */
  link: "text-primary not-disabled:not-has-[input:disabled]:hover:underline",
  /**
   * Shape and touch target only — no colour of its own.
   *
   * For a control whose fill *is* the state of the row it sits in, so a
   * variant's own hue would have to be overridden away at every call site:
   * the roll-call targets, which are bordered danger when someone did not come
   * back, sunken when the result is settled, and boxless while the routine
   * choice is still on offer. Every other variant answers "what kind of button
   * is this"; these rows answer it per person, per checkpoint.
   *
   * This is the gap that produced four hand-copied class strings — the live
   * roll call, the offline manifest, the check-in queue, and a fourth — each
   * re-deriving the dock target because the wrapper had no way to say "the
   * shape, and I will bring the colour."
   */
  bare: "",
} as const;

/**
 * Each size names its horizontal padding separately from the rest of its
 * classes, because `flush` below has to remove exactly that and nothing else.
 *
 * It is a field rather than something parsed back out of one class string on
 * the way past: a regex for "the `px-*` token" gets a variant-prefixed padding
 * wrong in the worst available way. `/\bpx-[^\s]+/` matches the `px-6` *inside*
 * `sm:px-6` — the `:` is a word boundary — and strips it, leaving a bare `sm:`
 * in the class attribute, which is not a class at all. Keeping the padding in
 * its own field means a size may hold `px-4 sm:px-6` tomorrow and `flush` still
 * drops the whole thing, at every breakpoint, with nothing to parse.
 *
 * So: `x` holds every horizontal-padding utility the size wants, responsive
 * variants included, and `rest` holds no `px-*` at all. `button.test.ts` pins
 * both halves of that.
 */
const sizes = {
  sm: { x: "px-3", rest: "py-2 text-sm font-medium" },
  /**
   * The default staff button, drawn as Reef ships it: 48px tall with a 16px
   * label (ADR 20260901-diveday-reimagined's system sheet, "Buttons — 48px
   * tall, 16px label"). The base's `min-h-11` stays the floor every *other*
   * size clears; this one stands 4px above it so the label can be body-size
   * without crowding the box, and so the desk's one primary reads at the same
   * size as the dock's `boat` target minus the extra height. `sm` is the dense
   * variant a table row or a chip row reaches for, unchanged at 44/14.
   *
   * **The size follows the surface, never the button's importance.** Importance
   * is the variant's job (filled, bordered, plain); the label size is decided
   * by what the button sits in — a page header, a form's action row or a card
   * body takes this default, a ledger row, a table cell or a chip row takes
   * `sm` — and every button in one row takes the same one. A 16px primary
   * beside a 14px "Cancel" was the most repeated drift in the app (nine rows), and the former `lg`
   * and `cta` rungs, which differed from this
   * one only in 4px of padding and a weight, went with it.
   */
  md: { x: "px-4", rest: "min-h-12 py-2.5 text-base font-medium" },
  /**
   * Dock target: a 56px, 16px-label action for wet-hands boat surfaces.
   *
   * `touch-manipulation` is part of the size rather than something call sites
   * remember: it drops the browser's ~300ms double-tap-to-zoom wait, and the
   * surfaces that reach for this size are the ones where a tap that seems not
   * to have registered gets tapped again — which on a roll call is how one
   * person gets marked aboard twice.
   */
  boat: { x: "px-6", rest: "min-h-14 touch-manipulation py-3.5 text-base font-semibold" },
  /** The one primary Deck action: a 72px target with an 18px label for wet hands. */
  // diveday:allow-type-ramp: This is the shared Deck action label size, not a heading.
  deck: { x: "px-6", rest: "min-h-18 touch-manipulation py-5.5 text-lg font-semibold" },
  /**
   * A square target holding one glyph and no label — a row's "remove", a
   * month stepper's arrow.
   *
   * It exists because `buttonClass` could not express it, and four surfaces
   * each answered that by hand: two spelled the box `min-h-11 min-w-11` and
   * two `size-11`, two rounded it `lg` and two `full`, and the glyph inside
   * came out `text-sm font-semibold`, `text-sm font-bold`, and `text-lg
   * leading-none`. A wrapper gap is why a control drifts four ways, so the
   * gap is what gets closed.
   *
   * The width is `w-12` against `min-h-12` rather than `size-12`: a fixed
   * height would clip a glyph whose line box is taller than 48px, where a
   * floor grows with it. 48px, not the 44px floor, so the square stands level
   * with `md` and with a `controlClass` box on the same line.
   */
  icon: { x: "px-0", rest: "w-12 min-h-12 text-base" },
  /**
   * `icon`'s square at `sm`'s height: 44px, for a glyph with no label in a row
   * of `sm` controls — a review row's "more", the week board's departure
   * menu, the safety checklist's arrows. A glyph-only `sm` was `px-3` around a
   * 16px glyph, 40px wide against the 44px floor (pixel probe),
   * and `icon` would stand 4px taller than the buttons beside it. `w-11`
   * against the base's `min-h-11`, for the reason `icon` gives.
   */
  "icon-sm": { x: "px-0", rest: "w-11 text-sm" },
  /**
   * The roll-call mark: a **circular 56px** target holding one drawn glyph and
   * no label at all, for the manifest's one-tap-per-person row (ADR
   * 20260827-the-departure-is-two-working-surfaces, decision 3).
   *
   * Not `icon` and not `boat`, for a reason each. `icon` is the 48px desk
   * target, and this is worked one-handed on a wet deck where 56px is the
   * floor. `boat` is that 56px — but as a *minimum height* on a label-shaped
   * box, so a glyph-only button on it comes out 56 tall and about 60 wide, an
   * almost-circle. `size-14` fixes both axes, which is what lets it be a true
   * circle.
   *
   * `touch-manipulation` for the same reason `boat` carries it: it drops the
   * browser's ~300ms double-tap-to-zoom wait, and this is the exact control
   * where a tap that seems not to have registered gets tapped again — which on
   * a roll call is how one person gets marked aboard twice.
   *
   * It is always drawn round (`CIRCLES`), whatever `shape` says.
   */
  mark: { x: "px-0", rest: "size-14 touch-manipulation" },
} as const;

/**
 * **A 44px target that takes only its line's room**, reaching past the line on
 * one side. `tapTargetLinkClass`'s floor, for a quiet link whose row cannot
 * spare 44px of flow: the link stands on a block exactly its words' line box
 * (`line`, plus that line's height: `h-4` for a 16px line, `h-5` for text-sm's
 * 20px), so the flow measures the words, and the target's spare reaches out of
 * the block on the one side where nothing is drawn.
 *
 * - `up`: the content on the box's bottom edge, the spare above the line. The
 *   eyebrow back-link over a page title (`EYEBROW_TAP_WRAPPER`, K-395), whose
 *   focus ring ran through the title's cap tops while the box was centred.
 * - `down`: the content on the box's top edge, the spare below the line. The
 *   log door under "3 seats open" beside the seat dial (`DayStation.tsx`,
 *   K-186), where a centred ring would run through the line above.
 *
 * `target` goes on the link and is spelled whole, not `tapTargetLinkClass`
 * plus an `items-*`: two `align-items` utilities on one element resolve by
 * stylesheet order, not by the order they are written.
 */
export const tapTargetOverhangClass = {
  up: { line: "flex items-end", target: "inline-flex min-h-11 min-w-11 items-end" },
  down: { line: "flex items-start", target: "inline-flex min-h-11 min-w-11 items-start" },
} as const;

/**
 * **A text link that is also a tap target**, for the one case a button is not:
 * the link that opens the record a row or a card is about.
 *
 * Not a button variant — it stays a link, keeps its own ink, and carries no
 * chrome. What it borrows from the button vocabulary is the *floor*, because
 * that is the thing this file already owns: `min-h-11 min-w-11` makes the
 * target at least 44px in both dimensions, the same floor `sizes.icon`
 * guarantees, and for the same reason (`docs/design/principles.md` §2, one
 * hand in glare with wet fingers).
 *
 * Three staff tables and the check-in queue were shipping this as an 18px word
 * — 34 of them on the gear register, tapped standing at the wall.
 * `inline-flex items-center` is what lets the floor apply to an inline link at
 * all: `min-height` does nothing to a non-replaced inline box.
 */
export const tapTargetLinkClass = "inline-flex min-h-11 min-w-11 items-center";

/**
 * **A link inside a sentence**: the words' own ink, underlined, and the link
 * colour under the pointer.
 *
 * For an address or a name that sits in running text — "write to
 * support@dive.day", "coming from EVE, DiveShop360 or a spreadsheet" — where a
 * `link` button would break the line with its box and its target floor (a link
 * in a sentence is exempt from the 44px target, WCAG 2.5.8). The underline
 * says "link" at rest; the colour change says "this one" under the pointer.
 * These were bare `underline` and looked the same hovered as at rest (K-500).
 * A link already in the link colour is a different case: `text-primary` with
 * `hover:underline` (the `link` variant's own pair) is how most inline links
 * are spelled.
 */
export const proseLinkClass = "underline hover:text-primary";

/**
 * **A link inside a form's note, with a thumb's hit area**. The SMS consent note's "Privacy policy"
 * was a 74×15
 * target under a phone field a diver fills in standing on a dock. Vertical
 * padding on an inline box grows what a tap can land on without moving a
 * single line: the line box ignores it, so the note looks exactly as
 * `proseLinkClass` draws it. 14px a side brings a 15–16px line to about 44.
 * Only for a note's link, never running prose: in a paragraph the padding
 * would reach into the lines above and below and take their taps.
 */
export const formNoteLinkClass = `${proseLinkClass} py-3.5`;

/**
 * **The 20px line a 44px link stands on**, for a `text-sm` link with a line of
 * its own: the last line of a card, the "All courses" beside a section's
 * heading.
 *
 * Why, at length: `docs/engineering/code-notes/components-ui-button.md`, "tapTargetLineClass".
 */
export const tapTargetLineClass = "flex h-5 items-center";

/**
 * **A `secondary` box that wears a state in its edge** — the waiver delivery
 * buttons, each outlined in what we last knew about its channel (sent, failed,
 * unavailable, copied).
 *
 * Those drew it as a `ring-2` through `className`, because a second border
 * colour there loses to `secondary`'s own `border-border` by stylesheet
 * order. But a ring sits *outside* the border: the box had two edges, a 2px
 * hue and then the grey hairline inside it, and a ring takes no room, so two
 * ringed buttons in a `gap-2` row stood 4px apart while the plain ones kept 8
 * (pixel probe). So the edge is an option: the border itself,
 * 2px, in the state's hue, instead of the hairline rather than beside it.
 *
 * The extra pixel a side comes back out of the padding (`EDGE_X`), so a
 * button that gains or loses its state keeps its width, and its label and
 * its neighbours stay where they were.
 */
const EDGES = {
  success: "border-success/50",
  danger: "border-danger/55",
  warning: "border-warning/55",
  /** A state that is neither good nor bad news — a link that was only copied. */
  strong: "border-border-strong",
} as const;

export type ButtonEdge = keyof typeof EDGES;

/** Each size's horizontal padding less the 1px a 2px edge adds on each side. Spelled whole, for Tailwind to find. */
const EDGE_X: Record<ButtonSize, string> = {
  sm: "px-2.75",
  md: "px-3.75",
  boat: "px-5.75",
  deck: "px-5.75",
  icon: "px-0",
  "icon-sm": "px-0",
  mark: "px-0",
};

export type ButtonVariant = keyof typeof variants;
export type ButtonSize = keyof typeof sizes;

/**
 * The horizontal padding, dropped. For a `link`-variant button that has to sit
 * flush with the prose it belongs to — a "See the full list" under a
 * checklist, a guide link under the claim it cites — where the size's `px-*`
 * reads as an unexplained indent.
 *
 * It is an option rather than something a caller passes through `className`
 * because passing it there **does not work**, for the same reason the type
 * scale lives on the sizes: two utilities for one property resolve by
 * stylesheet order, not by the order you wrote them, and Tailwind emits `px-0`
 * before `px-4`, so the size always wins. Three links on `/pricing` rendered 12
 * measured pixels inside the text above them while asking for `px-0`.
 *
 * Vertical padding and `min-h-11` stay: the touch target is why the padding is
 * there at all, and only the horizontal half is what misaligns the text.
 */
const FLUSH = "px-0";

/** Symmetric target room for a short unpainted label, returned as an equal outdent. */
const FLUSH_PADDED = "-mx-2 px-2";

/**
 * **`flush` on a variant whose hover paints a fill keeps room around the label.**
 *
 * Why, at length: `docs/engineering/code-notes/components-ui-button.md`, "FLUSH_HOVER_FILL".
 */
const FLUSH_HOVER_FILL = "-mx-2 px-1.75";

/** The variants that paint nothing of their own around their words, hover included. */
const PAINTS_NOTHING: ReadonlySet<ButtonVariant> = new Set(["link", "bare"]);

/** The variants that paint only on hover, and so need room kept around the label. */
const HOVER_FILL: ReadonlySet<ButtonVariant> = new Set(["ghost", "danger-ghost"]);

/**
 * The variants painted at rest — a filled or bordered box. A box lines up by
 * its edge, not by its label (docs/design/pixel-craft.md, class 3), so there is
 * no label for `flush` to line up: the type refuses `flush` on them, and at
 * runtime it changes nothing.
 */
type PaintedAtRest = "primary" | "secondary" | "outline" | "danger" | "danger-solid";

/**
 * The horizontal padding a button renders with. A size that carries none — the
 * `icon` and `mark` squares — has nothing for `flush` to drop and no label to
 * line up, and is left exactly as it is; so is a variant painted at rest.
 */
function horizontalPadding(variant: ButtonVariant, x: string, flush: boolean | "padded") {
  if (!flush || x === FLUSH) return x;
  if (PAINTS_NOTHING.has(variant)) return flush === "padded" ? FLUSH_PADDED : FLUSH;
  if (HOVER_FILL.has(variant)) return FLUSH_HOVER_FILL;
  return x;
}

/**
 * **`outdent` is `flush`'s vertical twin, for a quiet button that ends a padded
 * box.** A `ghost` `sm` is a 44px box around a 20px line, so 12px of box sits
 * under its word that nobody sees; last in a card, that box adds to the card's
 * padding, and the card reads bottom-heavy — the team card measured 21px above
 * the name and 33px under "Disable", the safety checklist at 390 16px against
 * 28px (pixel probe). `block-end` gives the unseen half back as a
 * negative bottom margin, so the target stays whole while that half sits in
 * the padding; `block-end-phone` does it below `sm` only, for a button that
 * drops to a line of its own there (`ListItemActions`); `block-end-wide` does
 * it from `sm` up only, for a button that ends its box beside words there and
 * stacks over words below `sm`, where its unseen half would lie over them and
 * take their taps (the waiver's "Save and finish later", K-493).
 *
 * Why, at length: `docs/engineering/code-notes/components-ui-button.md`, "ButtonOutdent".
 */
export type ButtonOutdent = "block-end" | "block-end-phone" | "block-end-wide";

/**
 * The unseen half of each size's box, (height − line) / 2: 12px on the 44px
 * and 48px sizes, 16px on the 56px ones. Spelled whole, for Tailwind to find.
 */
const OUTDENT_12 = {
  "block-end": "-mb-3 align-bottom",
  "block-end-phone": "max-sm:-mb-3 max-sm:align-bottom",
  "block-end-wide": "sm:-mb-3 sm:align-bottom",
} as const;
const OUTDENT_16 = {
  "block-end": "-mb-4 align-bottom",
  "block-end-phone": "max-sm:-mb-4 max-sm:align-bottom",
  "block-end-wide": "sm:-mb-4 sm:align-bottom",
} as const;
const OUTDENT_22 = {
  "block-end": "-mb-5.5 align-bottom",
  "block-end-phone": "max-sm:-mb-5.5 max-sm:align-bottom",
  "block-end-wide": "sm:-mb-5.5 sm:align-bottom",
} as const;
const OUTDENT: Record<ButtonSize, Record<ButtonOutdent, string>> = {
  sm: OUTDENT_12,
  md: OUTDENT_12,
  icon: OUTDENT_12,
  "icon-sm": OUTDENT_12,
  boat: OUTDENT_16,
  deck: OUTDENT_22,
  mark: OUTDENT_16,
};

/**
 * **The arrow on a link that goes to another page**, drawn by the style so
 * no string carries a typed "→" to forget, mistype or translate.
 * A text link that opens another page on this site wears it; a button, an
 * in-page jump (`#id`), a back link (its "←" leads), a `mailto:` and an
 * external link (its "↗" is a literal in the label) do not. A space of
 * `0.375em` before it, not a typed space, so the arrow can never wrap alone.
 * `buttonClass({ variant: "link", arrow: true })` adds it; a link that is not
 * a button style appends this constant.
 */
export const ARROW_LINK_CLASS = "after:ms-[0.375em] after:content-['→']";

function blockEndOutdent(variant: ButtonVariant, size: ButtonSize, outdent?: ButtonOutdent) {
  if (!outdent || !(PAINTS_NOTHING.has(variant) || HOVER_FILL.has(variant))) return "";
  return OUTDENT[size][outdent];
}

export function buttonClass<V extends ButtonVariant = "primary">({
  variant = "primary" as V,
  size = "md",
  flush,
  outdent,
  edge,
  arrow = false,
  busy = false,
  shape = "rounded",
  className = "",
}: {
  variant?: V;
  size?: ButtonSize;
  /** The corner: the control rung (`rounded`, the default) or a `pill`. See `SHAPES`. */
  shape?: ButtonShape;
  /**
   * Line the label up with adjacent text: the size's horizontal padding is
   * dropped (`link`, `bare`), or traded for 8px of room and an equal negative
   * margin (`ghost`, `danger-ghost`; see `FLUSH_HOVER_FILL`). Refused on a
   * variant painted at rest, whose box is what lines up.
   * `"padded"` keeps symmetric 8px target room on `link` or `bare`, with the
   * same outdent, when a short label would otherwise make a narrow target.
   */
  flush?: V extends PaintedAtRest
    ? false
    : V extends "link" | "bare"
      ? boolean | "padded"
      : boolean;
  /**
   * Sink the unseen lower half of a quiet button's target into the padding of
   * the box it ends, everywhere (`block-end`), below `sm` (`block-end-phone`) or
   * from `sm` up (`block-end-wide`).
   * Refused on a variant painted at rest. See `OUTDENT`.
   */
  outdent?: V extends PaintedAtRest ? undefined : ButtonOutdent;
  /**
   * A state worn as the box's own 2px border, in place of `secondary`'s
   * hairline. `secondary` only. See `EDGES`.
   */
  edge?: V extends "secondary" ? ButtonEdge : undefined;
  /** Draw the arrow of a link to another page (`ARROW_LINK_CLASS`). `link` only. */
  arrow?: V extends "link" ? boolean : false;
  /**
   * This control's disabled state means "in flight", not "unavailable" — every
   * `SubmitButton`, which disables itself for the duration of its own submit.
   * Renders a wait cursor instead of a not-allowed one. See `DISABLED`.
   */
  busy?: boolean;
  className?: string;
} = {}) {
  const { x, rest } = sizes[size];
  const corner = SHAPES[CIRCLES.has(size) ? "pill" : shape];
  const end = blockEndOutdent(variant, size, outdent);
  const edged = variant === "secondary" && edge ? edge : undefined;
  const paint = edged ? `border-2 ${EDGES[edged]} ${SECONDARY_FACE}` : variants[variant];
  const padding = edged ? EDGE_X[size] : horizontalPadding(variant, x, flush ?? false);
  // Only where flush took effect: a square target has no label edge to line up.
  const start = variant === "link" && flush && padding !== x ? flushLinkBase : base;
  const arrowed = arrow ? ` ${ARROW_LINK_CLASS}` : "";
  return `${start} ${DISABLED[busy ? "busy" : "default"]} ${paint} ${rest} ${corner} ${padding}${
    end ? ` ${end}` : ""
  }${arrowed} ${className}`.trim();
}
