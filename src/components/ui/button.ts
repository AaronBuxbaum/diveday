/**
 * Canonical classes for buttons and button-shaped links (docs/design/forms-and-controls.md).
 * Two utilities for one property resolve by Tailwind's emission order, not the order written, so
 * size, colour, corner and padding are options here, never `className` (`buttonClassOverride`).
 * `cursor-pointer` is on the base because Tailwind v4's Preflight dropped it for `button`;
 * `pressable` is the press (ADR 20260907-nothing-from-nowhere).
 */
const base =
  "inline-flex min-h-11 cursor-pointer items-center justify-center gap-1 text-center pressable";

/** A flush link reads as text, so a wrapped label starts where its first line did. */
const flushLinkBase =
  "inline-flex min-h-11 cursor-pointer items-center justify-start gap-1 text-start pressable";

/** The corner is an option: Tailwind emits `.rounded-full` before `.rounded-lg`. */
const SHAPES = { rounded: "rounded-lg", pill: "rounded-full" } as const;

export const BUTTON_RADIUS = SHAPES;

export type ButtonShape = keyof typeof SHAPES;

/** Always a circle, whatever `shape` says. */
const CIRCLES: ReadonlySet<ButtonSize> = new Set(["mark"]);

/** Two meanings of disabled (`docs/engineering/code-notes/components-ui-button.md`, "DISABLED"). */
const DISABLED = {
  default:
    "disabled:cursor-not-allowed disabled:opacity-70 has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-70",
  busy: "disabled:cursor-wait disabled:opacity-70 has-[input:disabled]:cursor-wait has-[input:disabled]:opacity-70",
} as const;

const SECONDARY_FACE =
  "bg-surface text-foreground not-disabled:not-has-[input:disabled]:hover:bg-foreground/8";

/**
 * Every box carries the same 1px border, transparent on a fill, so swapping variants never moves a
 * label (`docs/engineering/code-notes/components-ui-button.md`, "variants").
 */
const variants = {
  primary:
    "border border-transparent bg-primary text-primary-foreground not-disabled:not-has-[input:disabled]:hover:bg-primary-hover",
  /** The demoted action: a bordered box whose label is body text, not link blue. */
  secondary: `border border-border ${SECONDARY_FACE}`,
  /** `secondary` for the public pages, with the 3:1 `--border-strong` edge against the ground. */
  outline:
    "border border-border-strong bg-surface text-foreground not-disabled:not-has-[input:disabled]:hover:bg-foreground/8",
  ghost:
    "border border-transparent text-muted not-disabled:not-has-[input:disabled]:hover:bg-foreground/8 not-disabled:not-has-[input:disabled]:hover:text-foreground",
  danger:
    "border border-danger/40 text-danger not-disabled:not-has-[input:disabled]:hover:bg-danger-tint",
  /** A destructive choice among quiet siblings: the warning hue without the box. */
  "danger-ghost":
    "border border-transparent text-danger not-disabled:not-has-[input:disabled]:hover:bg-danger-tint",
  "danger-solid":
    "border border-transparent bg-danger text-primary-foreground not-disabled:not-has-[input:disabled]:hover:bg-danger/90",
  link: "text-primary not-disabled:not-has-[input:disabled]:hover:underline",
  /** Shape and touch target only, for a control whose fill is its row's state (the roll-call targets). */
  bare: "",
} as const;

/**
 * `x` holds every horizontal-padding utility, responsive ones included, and `rest` none, so `flush`
 * drops it without parsing: a `px-*` regex would strip the `px-6` inside `sm:px-6` (`button.test.ts`).
 */
const sizes = {
  sm: { x: "px-3", rest: "py-2 text-sm font-medium" },
  /**
   * 48px with a 16px label (ADR 20260901-diveday-reimagined). The size follows the surface, never
   * the importance: every button in one row takes the same one.
   */
  md: { x: "px-4", rest: "min-h-12 py-2.5 text-base font-medium" },
  /** `touch-manipulation` drops the double-tap-zoom wait, or a roll call marks one person aboard twice. */
  boat: { x: "px-6", rest: "min-h-14 touch-manipulation py-3.5 text-base font-semibold" },
  // diveday:allow-type-ramp: This is the shared Deck action label size, not a heading.
  deck: { x: "px-6", rest: "min-h-18 touch-manipulation py-5.5 text-lg font-semibold" },
  /** One glyph, no label; `w-12` against `min-h-12` so a tall glyph grows the box instead of clipping. */
  icon: { x: "px-0", rest: "w-12 min-h-12 text-base" },
  /** `icon`'s square at `sm`'s 44px height. */
  "icon-sm": { x: "px-0", rest: "w-11 text-sm" },
  /**
   * The roll-call mark, a true 56px circle (ADR 20260827-the-departure-is-two-working-surfaces):
   * `boat` is only a minimum height, so its glyph button would be an almost-circle.
   */
  mark: { x: "px-0", rest: "size-14 touch-manipulation" },
} as const;

/**
 * A 44px target that takes only its line's room, the spare reaching up (`up`) or down (`down`)
 * where nothing is drawn. `target` is spelled whole: two `align-items` utilities resolve by stylesheet order.
 */
export const tapTargetOverhangClass = {
  up: { line: "flex items-end", target: "inline-flex min-h-11 min-w-11 items-end" },
  down: { line: "flex items-start", target: "inline-flex min-h-11 min-w-11 items-start" },
} as const;

/**
 * A text link that is also a 44px tap target (`docs/design/principles.md` §2); `inline-flex` is what
 * lets `min-height` apply to an inline link at all.
 */
export const tapTargetLinkClass = "inline-flex min-h-11 min-w-11 items-center";

/** A link inside a sentence, exempt from the 44px target (WCAG 2.5.8). */
export const proseLinkClass = "underline hover:text-primary";

/**
 * A form note's link with a thumb's hit area: vertical padding on an inline box grows the target
 * without moving a line. Never in running prose, where it would take neighbouring lines' taps.
 */
export const formNoteLinkClass = `${proseLinkClass} py-3.5`;

/** The 20px line a 44px link stands on (`docs/engineering/code-notes/components-ui-button.md`, "tapTargetLineClass"). */
export const tapTargetLineClass = "flex h-5 items-center";

/**
 * A state worn as `secondary`'s own border, 2px: a `ring` sits outside the border and takes no room.
 * `EDGE_X` gives the extra pixel back from the padding so the width holds.
 */
const EDGES = {
  success: "border-success/50",
  danger: "border-danger/55",
  warning: "border-warning/55",
  strong: "border-border-strong",
} as const;

export type ButtonEdge = keyof typeof EDGES;

/** Spelled whole, for Tailwind to find. */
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

/** The horizontal padding, dropped, for a link flush with its prose; the vertical target stays. */
const FLUSH = "px-0";

const FLUSH_PADDED = "-mx-2 px-2";

/** `docs/engineering/code-notes/components-ui-button.md`, "FLUSH_HOVER_FILL". */
const FLUSH_HOVER_FILL = "-mx-2 px-1.75";

const PAINTS_NOTHING: ReadonlySet<ButtonVariant> = new Set(["link", "bare"]);

const HOVER_FILL: ReadonlySet<ButtonVariant> = new Set(["ghost", "danger-ghost"]);

/** A box painted at rest lines up by its edge (docs/design/pixel-craft.md), so `flush` is refused. */
type PaintedAtRest = "primary" | "secondary" | "outline" | "danger" | "danger-solid";

function horizontalPadding(variant: ButtonVariant, x: string, flush: boolean | "padded") {
  if (!flush || x === FLUSH) return x;
  if (PAINTS_NOTHING.has(variant)) return flush === "padded" ? FLUSH_PADDED : FLUSH;
  if (HOVER_FILL.has(variant)) return FLUSH_HOVER_FILL;
  return x;
}

/**
 * `flush`'s vertical twin: the unseen lower half of a quiet button's box goes into the padding it
 * ends (`docs/engineering/code-notes/components-ui-button.md`, "ButtonOutdent").
 */
export type ButtonOutdent = "block-end" | "block-end-phone" | "block-end-wide";

/** (height − line) / 2 per size, spelled whole for Tailwind. */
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
 * The arrow on a link to another page on this site, drawn by the style so no string carries a
 * typed "→"; the `0.375em` margin keeps it from wrapping alone.
 */
export const ARROW_LINK_CLASS = "after:ms-[0.375em] after:content-['→']";

function blockEndOutdent(variant: ButtonVariant, size: ButtonSize, outdent?: ButtonOutdent) {
  if (!outdent || !(PAINTS_NOTHING.has(variant) || HOVER_FILL.has(variant))) return "";
  return OUTDENT[size][outdent];
}

export function buttonClass<V extends ButtonVariant = "primary">({
  variant: chosen,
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
  shape?: ButtonShape;
  /**
   * Line the label up with adjacent text; refused on a variant painted at rest. `"padded"` keeps
   * 8px of target room with an equal outdent.
   */
  flush?: V extends PaintedAtRest
    ? false
    : V extends "link" | "bare"
      ? boolean | "padded"
      : boolean;
  outdent?: V extends PaintedAtRest ? undefined : ButtonOutdent;
  edge?: V extends "secondary" ? ButtonEdge : undefined;
  arrow?: V extends "link" ? boolean : false;
  /** Disabled means "in flight" (`SubmitButton`): a wait cursor, not not-allowed. */
  busy?: boolean;
  className?: string;
} = {}) {
  const variant: ButtonVariant = chosen ?? "primary";
  const { x, rest } = sizes[size];
  const corner = SHAPES[CIRCLES.has(size) ? "pill" : shape];
  const end = blockEndOutdent(variant, size, outdent);
  const edged = variant === "secondary" && edge ? edge : undefined;
  const paint = edged ? `border-2 ${EDGES[edged]} ${SECONDARY_FACE}` : variants[variant];
  const padding = edged ? EDGE_X[size] : horizontalPadding(variant, x, flush ?? false);
  const start = variant === "link" && flush && padding !== x ? flushLinkBase : base;
  const arrowed = arrow ? ` ${ARROW_LINK_CLASS}` : "";
  return `${start} ${DISABLED[busy ? "busy" : "default"]} ${paint} ${rest} ${corner} ${padding}${
    end ? ` ${end}` : ""
  }${arrowed} ${className}`.trim();
}
