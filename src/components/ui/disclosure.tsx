import type { ReactNode } from "react";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { cardSummaryClass, SectionCard } from "@/components/ui/card";
import { DisclosureCaret, type DisclosureCaretDirection } from "@/components/ui/DisclosureCaret";

/**
 * A summary's caret in a box one first line tall, so it sits on the first line of a wrapped title.
 * `line` is that height: `h-lh`, the title's type beside it, or `h-9` for a row of chips.
 */
export function SummaryCaret({
  direction = "right",
  line = "h-lh",
  className = "",
}: {
  direction?: DisclosureCaretDirection;
  line?: string;
  className?: string;
}) {
  return (
    <span className={`flex shrink-0 items-center ${line}`}>
      <DisclosureCaret direction={direction} className={className} />
    </span>
  );
}

/**
 * A danger zone: the one irreversible act on a page, behind a disclosure. It opens on its own
 * outcome, because a refusal inside a shut disclosure reads as the act having happened.
 */
export function DangerDisclosure({
  summary,
  open,
  className = "",
  children,
}: {
  summary: ReactNode;
  open?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      className={`group/danger rounded-panel border border-danger/30 bg-danger/5 ${className}`.trim()}
    >
      <summary
        className={cardSummaryClass({
          tone: "danger",
          className:
            "min-h-12 justify-between px-4 py-3 text-base font-semibold text-danger sm:px-5",
        })}
      >
        <span className="min-w-0">{summary}</span>
        <SummaryCaret direction="down" className="size-4 group-open/danger:rotate-180" />
      </summary>
      <div className="border-t border-danger/20 p-4 text-sm sm:p-5">{children}</div>
    </details>
  );
}

/**
 * A group of collapsables as one object: hairline-divided `<details>` rows in a card shell. Flex on
 * a `<summary>` drops Chromium's triangle, so the caret is the affordance; the group heading above
 * belongs to the page, so each row's heading is an `h3`.
 */
export function DisclosureRowList({
  hairline = false,
  className = "",
  children,
}: {
  /** Rows on hairlines with no card, flush with the page edge, as the course FAQ reads. */
  hairline?: boolean;
  className?: string;
  children: ReactNode;
}) {
  if (hairline) {
    return (
      <div
        className={`divide-y divide-border border-y border-border [&>details>div]:px-0 [&>details>summary]:px-0 [&>div]:px-0 [&>details>summary:hover]:bg-transparent ${className}`.trim()}
      >
        {children}
      </div>
    );
  }
  // Each row pads itself; `overflow-hidden` rounds the hover fill at the corners.
  return (
    <SectionCard
      as="div"
      padding="none"
      className={`divide-y divide-border overflow-hidden ${className}`.trim()}
    >
      {children}
    </SectionCard>
  );
}

/**
 * A full-width `<summary>`'s ring, drawn inside: the list's `overflow-hidden` cut the outside ring.
 * The corners are spelled against the `<details>`, whose shadow slot gives `inherit` no radius.
 */
export const LIST_ROW_SUMMARY_RING =
  "focus-visible:focus-ring-inset [details:first-child>&]:rounded-t-panel [details:last-child:not([open])>&]:rounded-b-panel";

/** `SectionCard`'s inset, so the rows' headings line up with the cards around them. */
const SUMMARY_CLASS = `flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-4 transition-brand [&::-webkit-details-marker]:hidden hover:bg-surface-sunken sm:px-5 ${LIST_ROW_SUMMARY_RING}`;

const BODY_CLASS = "px-4 pb-6 sm:px-5";

export function DisclosureRow({
  id,
  heading,
  value,
  open,
  className = "",
  children,
}: {
  /** On the `<details>`; `AutoOpenDetails` opens it, since the native reveal opens only ancestors. */
  id: string;
  heading: string;
  /** Saved facts, readable while the editor is closed. */
  value?: ReactNode;
  open?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <AutoOpenDetails
      id={id}
      openOnHash={id}
      open={open}
      className={`group/row scroll-mt-24 ${className}`.trim()}
    >
      <summary className={SUMMARY_CLASS}>
        {/* A heading in a `<summary>` is flattened by some screen readers; kept, as in `SettingsRows`. */}
        {value != null ? (
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold">{heading}</h3>
            <div className="mt-1 whitespace-normal break-words text-base text-muted">{value}</div>
          </div>
        ) : (
          <h3 className="text-base font-semibold">{heading}</h3>
        )}
        <DisclosureCaret
          direction="down"
          // A space ends the rotate class, or the stylesheet scanner misses it.
          className={`size-4 text-muted group-open/row:rotate-180 ${value != null ? "mt-1 self-start" : ""}`}
        />
      </summary>
      <div className={BODY_CLASS}>{children}</div>
    </AutoOpenDetails>
  );
}

/**
 * A compact secondary-detail row (ADR 20260830-responsive-surface-consistency): the settled value
 * at rest, the form behind one native disclosure. Stacked below `sm`, the value takes the words'
 * column, not the caret's.
 */
export function CompactDisclosureRow({
  id,
  label,
  value,
  open,
  holdOpen,
  onToggle,
  className = "",
  bodyClassName = "mt-3",
  children,
}: {
  id?: string;
  label: ReactNode;
  value?: ReactNode;
  open?: boolean;
  /** Opens and never shuts, for a notice already gone from the URL; replaces `open`. */
  holdOpen?: boolean;
  /** For a body that should wait until opened (`CounterQrCard`'s ~50 KB encoder). */
  onToggle?: (open: boolean) => void;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const rowClass = `group/compact-row ${className}`.trim();
  const body = (
    <>
      <summary className="-mx-2 grid min-h-11 cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)] content-center items-start gap-x-2 gap-y-1 rounded-lg px-2 py-2 text-sm select-none transition-brand [&::-webkit-details-marker]:hidden hover:bg-surface-sunken hover:text-primary sm:grid-cols-[max-content_minmax(0,1fr)] sm:items-center sm:gap-3">
        <span className="contents sm:flex sm:min-w-0 sm:items-center sm:gap-2">
          <SummaryCaret className="text-muted group-open/compact-row:rotate-90" />
          <span className="min-w-0 font-medium">{label}</span>
        </span>
        {value != null ? (
          <span className="col-start-2 min-w-0 max-w-full whitespace-normal break-words text-muted sm:col-start-auto sm:text-end">
            {value}
          </span>
        ) : null}
      </summary>
      <div className={bodyClassName}>{children}</div>
    </>
  );
  if (holdOpen !== undefined) {
    return (
      <AutoOpenDetails openOnHash={[]} id={id} open={holdOpen} className={rowClass}>
        {body}
      </AutoOpenDetails>
    );
  }
  return (
    <details
      id={id}
      open={open}
      onToggle={onToggle ? (event) => onToggle(event.currentTarget.open) : undefined}
      className={rowClass}
    >
      {body}
    </details>
  );
}

/** An answered row: the group's shape without a disclosure, since nothing is left to open. */
export function DisclosureRowMessage({
  id,
  heading,
  children,
}: {
  id: string;
  heading: string;
  /** A `div`, so a caller may pass an element. */
  children: ReactNode;
}) {
  return (
    <div id={id} className="rise-in px-4 py-5 sm:px-5">
      <h3 className="text-base font-semibold">{heading}</h3>
      <div className="mt-1 text-sm text-muted">{children}</div>
    </div>
  );
}
