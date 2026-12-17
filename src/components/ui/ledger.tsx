import Link from "next/link";
import type { ReactNode } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { SectionCard } from "@/components/ui/card";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { GROUP_META_CLASS, GroupLabel, type GroupLabelElement } from "@/components/ui/group-label";
import type { ToneName } from "./tone";

/** Shared ledger composition, native disclosure and text row kinds (ADR 20260827-clearwater-surface-language). */

/** Hover fill inset from the words, hairline to the fill edge, room for the focus ring (docs/design/pixel-craft.md). */

const FILL_ROOM = "-mx-2 px-2";

export const ledgerRowRoomClass = FILL_ROOM;

/** For lists whose final boundary belongs to following content. */
export const ledgerRowOpenBoxClass = `${FILL_ROOM} border-t border-border`;

/** With the closing rule, for loading placeholders. */
export const ledgerRowBoxClass = `${ledgerRowOpenBoxClass} last:border-b`;

const INSET_RING = "focus-visible:focus-ring-inset";

/** A collapsed horizon's summary: a ledger row's box and rule, ringed inside. */
const HORIZON_SUMMARY_CLASS = `${FILL_ROOM} flex min-h-14 cursor-pointer list-none items-center gap-3 border-t border-border py-1 transition-colors select-none [&::-webkit-details-marker]:hidden hover:bg-surface-sunken ${INSET_RING}`;
const HORIZON_LABEL_CLASS = "min-w-min flex-1 text-base font-semibold tracking-tight";
const HORIZON_META_CLASS = "min-w-0 text-end text-sm font-medium text-muted tabular-nums";

/**
 * The door's glyph at the end of a row that opens or folds, its box cropped to its ink
 * (`door-chevron`) so the arrow ends on the row's edge. `ink="current"` takes a link's colour.
 */
export function DoorChevron({
  className = "",
  ink = "muted",
}: {
  className?: string;
  ink?: "muted" | "current";
}) {
  return (
    <DiveDayIcon
      name="door-chevron"
      className={`h-4 w-auto shrink-0 ${ink === "muted" ? "text-muted" : ""} ${className}`
        .replace(/\s+/g, " ")
        .trim()}
    />
  );
}

/** Turned open, the chevron's ink overhangs by 2px, so it steps back; `translate` applies before `rotate`. */
const HORIZON_ARROW_OPEN = "group-open/fold:rotate-90 group-open/fold:-translate-x-0.5";

/**
 * A ledger group: its label and rows. `folded` makes it a native `<details>`, so semantics come
 * free and a JS failure leaves the rows a tap away; whether to fold is the caller's rule.
 */
export function LedgerGroup({
  label,
  meta,
  as = "p",
  id,
  folded,
  summaryVariant = "group",
  caret = "door",
  className = "",
  children,
}: {
  label: ReactNode;
  meta?: ReactNode;
  as?: GroupLabelElement;
  id?: string;
  folded?: boolean;
  summaryVariant?: "group" | "row";
  /** The `row` summary's glyph: the door's arrow, or the diver pages' down chevron. */
  caret?: "door" | "down";
  className?: string;
  children: ReactNode;
}) {
  const SummaryLabel = as;
  if (folded === undefined) {
    // The group owns the gap under its label; `ledger.test.tsx` refuses a margin on the list.
    return (
      <div className={className || undefined}>
        <GroupLabel as={as} id={id} meta={meta} className="mb-2">
          {label}
        </GroupLabel>
        {children}
      </div>
    );
  }
  return (
    <details open={!folded} className={`group/fold ${className}`.trim()}>
      {summaryVariant === "row" ? (
        <summary
          data-device-text-row=""
          data-device-text-horizon=""
          className={HORIZON_SUMMARY_CLASS}
        >
          <SummaryLabel id={id} className={HORIZON_LABEL_CLASS}>
            {label}
          </SummaryLabel>
          {meta != null ? (
            <span data-device-text-sentence="" className={HORIZON_META_CLASS}>
              {meta}
            </span>
          ) : null}
          {caret === "down" ? (
            <DisclosureCaret
              direction="down"
              className="size-4 text-muted transition-transform group-open/fold:rotate-180"
            />
          ) : (
            <DoorChevron className={`transition-transform ${HORIZON_ARROW_OPEN}`} />
          )}
        </summary>
      ) : (
        <summary
          className={`${FILL_ROOM} flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-2 rounded-lg py-1 transition-colors select-none [&::-webkit-details-marker]:hidden hover:bg-surface-sunken`}
        >
          <DisclosureCaret className="text-muted group-open/fold:rotate-90" />
          <GroupLabel as={as} id={id} className="min-w-0 flex-1">
            {label}
          </GroupLabel>
          {/* Below `sm` the meta takes its own line, or a long label wraps three lines deep. */}
          {meta != null ? (
            <span className={`${GROUP_META_CLASS} max-sm:basis-full max-sm:text-end`}>{meta}</span>
          ) : null}
        </summary>
      )}
      {children}
    </details>
  );
}

export type LedgerRowKindTone = Extract<ToneName, "danger" | "warning" | "neutral">;

/**
 * The kind's column, so every row's sentence starts on one edge; a longer word wraps inside it.
 * 92px on a phone, where the sentence needs the room, 104px from `sm` up.
 */
export const ledgerKindColumnClass = "w-23 sm:w-26";

/**
 * Tone in the ink, never a fill. `warning` is `-strong` because the word may sit on a sunken
 * hover fill, where raw `text-warning` fails AA; `text-danger` passes everywhere.
 */
const KIND_TONE_INK = {
  danger: "text-danger",
  warning: "text-warning-strong",
  neutral: "text-muted",
} as const;

/** A row's kind as a word, not a chip (ADR 20260827-clearwater-surface-language). */
export function RowKind({
  word,
  tone,
  count,
  className = "",
}: {
  word: string;
  tone: LedgerRowKindTone;
  /** A tally inside the label ("Waiver · 3"), so it never reads as a stray digit; only positive. */
  count?: number;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 text-sm font-medium ${KIND_TONE_INK[tone]} ${className}`.trim()}
    >
      {word}
      {count === undefined || !Number.isFinite(count) || count <= 0 ? null : (
        <>
          <span aria-hidden="true" className="font-normal opacity-60">
            ·
          </span>
          <span className="tabular-nums">{count}</span>
        </>
      )}
    </span>
  );
}

/**
 * Whether a row is a door, as one union: an overlay link with no name is an axe `link-name`
 * violation, so the type asks for the name with the destination.
 */
type LedgerRowDoor =
  | { href: string; linkLabel: string; reserveDoorSlot?: never }
  | {
      href?: never;
      linkLabel?: never;
      /** A plain row among doors keeps the door's glyph, unseen, so its `trailing` ends on their edge. */
      reserveDoorSlot?: boolean;
    };

/**
 * The row's vertical inset, and the only one: what a row opens onto adds none, or it doubles
 * (`ledger.test.tsx`). `none` is for a child that paints its whole box.
 */
const ROW_PAD = { md: "py-2", lg: "py-3", xl: "py-4", none: "" } as const;

/**
 * A stacked row's bottom inset when its kind shares a line with a control, matching the air over
 * the kind; keyed on `data-ledger-fix`, never a button in the sentence.
 */
const KIND_LINE_FIX_ROOM = {
  md: "max-sm:has-[>[data-ledger-fix]_:is(a,button)]:pb-4",
  lg: "max-sm:has-[>[data-ledger-fix]_:is(a,button)]:pb-5",
  xl: "max-sm:has-[>[data-ledger-fix]_:is(a,button)]:pb-6",
  none: "max-sm:has-[>[data-ledger-fix]_:is(a,button)]:pb-2",
} as const satisfies Record<keyof typeof ROW_PAD, string>;

/** A hairline row on the page background (`docs/engineering/code-notes/components-ui-ledger.md`, "LedgerRow"). */
export function LedgerRow({
  leading,
  kind,
  children,
  trailing,
  below,
  trailingPassthrough = false,
  href,
  linkLabel,
  reserveDoorSlot = false,
  size = "md",
  pad = "md",
  align = "center",
  closed = true,
  stacked = false,
  as: Tag = "li",
  id,
  className = "",
}: {
  id?: string;
  leading?: ReactNode;
  kind?: { word: string; tone: LedgerRowKindTone };
  children: ReactNode;
  trailing?: ReactNode;
  below?: ReactNode;
  trailingPassthrough?: boolean;
  /** `md` is 52px, Reef's row floor; `lg` is 56px. */
  size?: "md" | "lg";
  pad?: keyof typeof ROW_PAD;
  /**
   * `first-line`: from `sm` up, kind, content and fix share the first line's baseline instead of
   * centring on a block of lines.
   */
  align?: "center" | "first-line";
  closed?: boolean;
  stacked?: boolean;
  /** `article` for a self-contained person record with its own controls; its list is a `<div>`. */
  as?: "li" | "div" | "article";
  className?: string;
} & LedgerRowDoor) {
  return (
    <Tag
      data-device-text-ledger={kind ? "kind" : "plain"}
      id={id}
      className={`relative flex items-center gap-3 ${below != null ? "flex-wrap" : ""} ${
        closed ? ledgerRowBoxClass : ledgerRowOpenBoxClass
      } ${ROW_PAD[pad]} ${
        size === "lg" ? "min-h-14" : "min-h-13"
      } ${align === "first-line" ? "sm:items-baseline sm:py-4" : ""} ${stacked ? "max-sm:flex-wrap max-sm:gap-y-1" : ""} ${
        stacked && kind && trailing != null ? KIND_LINE_FIX_ROOM[pad] : ""
      } ${href ? "pressable-row hover:bg-surface-sunken/60 has-[a:focus-visible]:bg-surface-sunken/60" : ""} ${className}`
        .replace(/\s+/g, " ")
        .trim()}
    >
      {leading != null ? <span className="shrink-0">{leading}</span> : null}
      {kind ? (
        <RowKind
          word={kind.word}
          tone={kind.tone}
          // Stacked, the kind has its own line and takes its natural width.
          className={
            stacked
              ? `${ledgerKindColumnClass} max-sm:order-1 max-sm:w-auto max-sm:whitespace-nowrap`
              : ledgerKindColumnClass
          }
        />
      ) : null}
      {/* Every `stacked` class is `max-sm:`, so opting in can only change the phone. */}
      <div
        data-device-text-sentence=""
        className={
          stacked
            ? kind
              ? "min-w-0 flex-1 max-sm:order-3 max-sm:basis-full"
              : "min-w-0 flex-1 max-sm:order-1"
            : "min-w-0 flex-1"
        }
      >
        {children}
      </div>
      {trailing != null ? (
        // `-my-2`: a 44px control overhangs the row's inset rather than growing it. On a stacked line
        // of its own the slot lets taps through except on what it holds; `z-20` while a `RowMenu` is out.
        <div
          data-ledger-fix=""
          className={`${
            stacked
              ? kind
                ? "relative z-10 -my-2 min-w-0 has-[[data-row-menu-open]]:z-20 max-w-full shrink-0 max-sm:order-2 max-sm:-my-1 max-sm:ms-auto"
                : "relative z-10 -my-2 min-w-0 has-[[data-row-menu-open]]:z-20 max-w-full shrink-0 max-sm:order-3 max-sm:my-0 max-sm:flex max-sm:basis-full max-sm:justify-end"
              : "relative z-10 -my-2 min-w-0 has-[[data-row-menu-open]]:z-20 max-w-full shrink-0"
          } ${
            trailingPassthrough
              ? "pointer-events-none"
              : stacked && !kind
                ? "max-sm:pointer-events-none max-sm:*:pointer-events-auto"
                : ""
          }`}
        >
          {trailing}
        </div>
      ) : null}
      {below != null ? (
        <div data-device-text-below="" className="w-full min-w-0 basis-full max-sm:order-4">
          {below}
        </div>
      ) : null}
      {href || reserveDoorSlot ? (
        // The door's glyph, under the overlay link, so a tap on it is a tap on the row; `invisible`
        // when only reserving the slot. On a first-line row it rides a zero-width space, since an
        // svg has no baseline.
        align === "first-line" ? (
          <span
            aria-hidden="true"
            className={`inline-flex shrink-0 items-center ${doorPlacement(stacked, kind, trailing)} ${href ? "" : "invisible"}`
              .replace(/\s+/g, " ")
              .trim()}
          >
            {ZERO_WIDTH_SPACE}
            <DoorChevron />
          </span>
        ) : (
          <DoorChevron
            className={`${doorPlacement(stacked, kind, trailing)} ${href ? "" : "invisible"}`}
          />
        )
      ) : null}
      {href ? (
        // The stretched link: the whole row is the target and the label names the destination.
        // Prefetch stays on (`docs/engineering/code-notes/components-ui-ledger.md`, "Prefetch").
        <Link
          href={href}
          aria-label={linkLabel}
          className={`absolute inset-0 z-0 rounded-[inherit] ${INSET_RING}`}
        />
      ) : null}
    </Tag>
  );
}

/** By code point, because a literal one is invisible in the source. */
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);

function doorPlacement(
  stacked: boolean,
  kind: { word: string; tone: LedgerRowKindTone } | undefined,
  trailing: ReactNode,
): string {
  if (!stacked) return "";
  return kind && trailing == null ? "max-sm:order-2 max-sm:ms-auto" : "max-sm:order-2";
}

/**
 * The inset group (ADR 20260827-clearwater-surface-language): rows in one `SectionCard` shell under
 * a small-caps label. Its unlabelled twin is `DisclosureRowList`.
 */
export function InsetGroup({
  label,
  meta,
  as = "p",
  bodyAs = "div",
  id,
  className = "",
  labelClassName = "",
  children,
}: {
  label?: ReactNode;
  meta?: ReactNode;
  as?: GroupLabelElement;
  /** `"ul"` where each row is one record; configuration rows stay `"div"`. */
  bodyAs?: "div" | "ul";
  id?: string;
  className?: string;
  labelClassName?: string;
  children: ReactNode;
}) {
  return (
    <div className={className || undefined}>
      {label != null ? (
        <GroupLabel
          as={as}
          id={id}
          meta={meta}
          className={labelClassName ? `mb-3 ${labelClassName}` : "mb-3"}
        >
          {label}
        </GroupLabel>
      ) : null}
      <SectionCard as={bodyAs} padding="none" className="divide-y divide-border overflow-hidden">
        {children}
      </SectionCard>
    </div>
  );
}
