import Link from "next/link";
import { groupLabelClass } from "@/components/ui/group-label";
import { tapTargetLinkClass } from "./button";

/**
 * The one data-table design, staff and public alike; a call site adjusts through props, never a
 * fork. Three phone strategies: `hideBelow` folds a column under the first cell, `minWidth` scrolls,
 * `stack` turns rows into labelled lines (globals.css `.table-stack`). Paper is never scrolled, so
 * no column is silently clipped. A numeric column says `numeric` on its `Th` and `Td`.
 */

const HIDE_BELOW = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
} as const;

/** Static strings because Tailwind cannot see an interpolated value; a sheet lifts the floor. */
const MIN_WIDTH = {
  "36rem": "min-w-[36rem]",
  "40rem": "min-w-[40rem]",
  "56rem": "min-w-[56rem]",
} as const;

export type TableMinWidth = keyof typeof MIN_WIDTH;

/**
 * Widths for the narrow describing columns: under `table-layout: fixed` unnamed columns are equal,
 * so pinning these lets the subject column take the rest. A hint about a column's role, not an escape hatch.
 */
const COLUMN_WIDTH = {
  "6rem": "w-24",
  "8rem": "w-32",
  "10rem": "w-40",
  "12rem": "w-48",
  "14rem": "w-56",
} as const;

export type TableColumnWidth = keyof typeof COLUMN_WIDTH;

/** `px-4` between columns; from `sm` the outer cells step out to 20px, a card's padding. */
const CELL_EDGE = "sm:first:ps-5 sm:last:pe-5";

const CELL_PAD = `px-4 py-3 ${CELL_EDGE}`;

const CELL_ALIGN = {
  top: "align-top",
  middle: "align-middle",
  // First-line baselines across the row, for a badge beside text.
  baseline: "align-baseline",
} as const;

/**
 * The table and its shell as one piece: the outer box clips corners, the inner one scrolls. A
 * table that is the surface wears the card shell; one already inside a card says `flush`.
 */
export function Table({
  minWidth,
  stack = false,
  flush = false,
  shellClassName = "",
  className = "",
  children,
}: {
  minWidth?: TableMinWidth;
  stack?: boolean;
  flush?: boolean;
  shellClassName?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`overflow-hidden ${
        flush ? "" : "rounded-panel border border-border bg-surface shadow-bed"
      } ${stack ? "table-stack" : ""} ${shellClassName}`
        .replace(/\s+/g, " ")
        .trim()}
    >
      {/* `table-scroll-shell` fades the far edge while more table lies past it. */}
      <div className="table-scroll-shell overflow-x-auto">
        <table
          className={`w-full table-layout-fixed text-sm ${minWidth ? MIN_WIDTH[minWidth] : ""} ${className}`.trim()}
          style={{ tableLayout: "fixed" }}
        >
          {children}
        </table>
      </div>
    </div>
  );
}

export function THead({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <thead className={className || undefined}>
      <tr className={`border-b border-border ${groupLabelClass()}`}>{children}</tr>
    </thead>
  );
}

export function Th({
  numeric = false,
  hideBelow,
  width,
  scope = "col",
  className = "",
  children,
}: {
  numeric?: boolean;
  hideBelow?: keyof typeof HIDE_BELOW;
  /** Pin a describing column narrow, never the subject's. */
  width?: TableColumnWidth;
  /** `row` for a first cell that names the row, so a screen reader attributes each figure to it. */
  scope?: "col" | "row";
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <th
      scope={scope}
      className={`overflow-hidden bg-clip-padding ${CELL_PAD} font-semibold ${numeric ? "text-end" : "text-start"} ${
        hideBelow ? HIDE_BELOW[hideBelow] : ""
      } ${width ? COLUMN_WIDTH[width] : ""} ${className}`.trim()}
    >
      {children}
    </th>
  );
}

export function TBody({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  // `break-inside-avoid`: a printed row split across pages separates a diver from their roll-call marks.
  return (
    <tbody className={`divide-y divide-border [&>tr]:break-inside-avoid ${className}`.trim()}>
      {children}
    </tbody>
  );
}

/** A row that opens a record: `relative` for `RowLink`'s overlay, so the row never gets the link without it. */
export function Tr({ className = "", children, ...rest }: React.ComponentPropsWithoutRef<"tr">) {
  return (
    <tr
      className={`group relative transition-colors hover:bg-surface-sunken ${className}`.trim()}
      {...rest}
    >
      {children}
    </tr>
  );
}

/**
 * The row's own link, at least 44px (`docs/design/principles.md` §2). A clipping `Td` holding it is
 * `relative` (`data-row-link`), so the overlay is the cell; `clip={false}` lets it win the whole row.
 * The focus ring is on the overlay, not the text: the pixel probe's `focus-invisible` here is
 * settled in `scripts/pixel-probe-settled.json` and excepted by `scripts/check-focus-rings.mjs`.
 */
export function RowLink({
  href,
  onClick,
  className = "",
  children,
}: {
  href: string;
  onClick?: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      data-row-link=""
      className={`${tapTargetLinkClass} after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:focus-ring-inset ${className}`.trim()}
    >
      {children}
    </Link>
  );
}

export function Td({
  numeric = false,
  muted = false,
  hideBelow,
  align = "top",
  pad = true,
  clip = true,
  label,
  className = "",
  children,
}: {
  /** Said above the value when a `stack` table stacks. */
  label?: string;
  numeric?: boolean;
  muted?: boolean;
  align?: keyof typeof CELL_ALIGN;
  hideBelow?: keyof typeof HIDE_BELOW;
  /** Off only for a tbody whose rows lay out stacked lines and own the padding. */
  pad?: boolean;
  /**
   * Let a `RowLink` overlay reach the whole row. Only when the row has exactly one destination,
   * and pair it with `break-words`: nothing clips the cell any more.
   */
  clip?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <td
      data-label={label}
      className={`${clip ? "overflow-hidden has-[>[data-row-link]]:relative" : ""} bg-clip-padding ${CELL_ALIGN[align]} ${pad ? CELL_PAD : ""} ${
        numeric ? "text-end whitespace-nowrap tabular-nums" : ""
      } ${muted ? "text-muted" : ""} ${hideBelow ? HIDE_BELOW[hideBelow] : ""} ${className}`
        .replace(/\s+/g, " ")
        .trim()}
    >
      {children}
    </td>
  );
}
