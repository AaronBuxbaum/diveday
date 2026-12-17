import Link from "next/link";
import { type CSSProperties, Fragment, type ReactNode } from "react";
import { StoredPhoto } from "@/components/StoredPhoto";
import { byPlace } from "@/components/ui/by-place";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { DoorChevron } from "@/components/ui/ledger";
import { FIGURE_LARGE_CLASS } from "@/components/ui/typography";

/**
 * **The week, at one line per departure** — ADR
 * 20260827-clearwater-surface-language, decision 8.
 *
 * A row is **the time, the title, and one meta line** (course session, where it
 * goes, what it asks of you) with the seat state and the price as the row's
 * trailing facts; everything else is on the trip page one tap below. A photo
 * and one evidence-backed fact may follow: posted conditions for the next 48
 * hours, otherwise one recent sighting.
 *
 * Two things the row keeps that look like detail and are not. **"+ 1 more dive
 * site"** rides the site fragment, because a two-tank day showing one site is
 * otherwise a discrepancy rather than a published plan. And **"Above your
 * level"** rides the requirement fragment, because the dimming beside it is
 * colour alone until a word names it (WCAG 1.4.1).
 *
 * The labels went with the lines. "Certification · Open Water or higher" reads
 * as a caption on a form; "Open Water or higher" is the fact, and
 * `tripRequirementMarkers` already words each marker so it can stand on its
 * own.
 */

export type WeekLedgerRow = {
  id: string;
  /** The shop-local calendar day, for the day rule above the first row of each day. */
  dayKey: string;
  dayParts: { day: string; weekday: string; month: string };
  /** The trip page. The whole row is a stretched link to it. */
  href: string;
  /** The stretched link's accessible name — date, title and seat state, spoken in full. */
  linkLabel: string;
  timeRange: string;
  /** When it sails, for the schedule's sheet, which states the year and the zone. */
  startsAt: Date;
  endsAt: Date;
  title: string;
  photoUrl?: string | null;
  fact?: string | null;
  /**
   * The shop's own word for this kind of day, leading the meta line (ADR
   * 20260904-reef-all-the-way-down, decision 2).
   *
   * Null is the ordinary case and pushes **nothing** — no fragment, no
   * separator, and never "Uncategorised". It is deliberately plain ink with no
   * tint, badge or tone: beside a certification marker on the same line, a
   * coloured "First time back in a while" reads as an eligibility rule rather
   * than as the shop's description of its own day.
   */
  lens: string | null;
  /** A course session names its course, and links to it — the row's one nested link. */
  course: { label: string; title: string; href: string } | null;
  /** Where it goes, already joined ("Molasses Reef and French Reef · + 1 more dive site"). */
  site: ReactNode | null;
  /** `tripRequirementMarkers` — each already worded to stand alone. Empty renders nothing. */
  requirements: readonly string[];
  /** The two words that give the dimming a name, or null. */
  aboveLevel: string | null;
  /** Worded seat state ("Full", "2 seats"). */
  capacityText: string;
  insufficientSeats?: boolean;
  /** `full` quiets the row's ink; the count itself is always plain muted text (B19). */
  capacityTone: "full" | "quiet";
  /** Already-formatted money, or null for a departure with no price set. */
  price: string | null;
  /** The boat left earlier today. */
  departed?: boolean;
};

/**
 * **The price's column is as wide as the list's longest price**, so every row's seat state and
 * chevron end on one x in whatever currency the shop sells in.
 */
function priceColumnWidth(rows: readonly WeekLedgerRow[]): string | null {
  const longest = Math.max(0, ...rows.map((row) => (row.price ? [...row.price].length : 0)));
  return longest > 0 ? `${longest + 0.5}ch` : null;
}

type PriceColumnStyle = CSSProperties & { "--price-col": string };

/**
 * **The margin of a row that belongs under the list** — the schedule's pager, "Show later
 * departures".
 */
export const WEEK_LEDGER_FOLLOWER_CLASS = "mt-9 sm:mt-10";

export function WeekLedger({
  stickyTop,
  rows,
  listLabel,
  departedSummary,
}: {
  rows: readonly WeekLedgerRow[];
  listLabel: string;
  /** "3 boats already out today": the one line a day's departed boats fold into. */
  departedSummary?: (count: number) => string;
  /**
   * Where the sticky day rule pins. The full page pins it *below* the chrome
   * bar, by the same token the bar sets its own height from (ADR
   * 20260827-clearwater-surface-language, decision 10) — at `top-0` the bar
   * paints over it and the day never shows once it starts sticking. An embed
   * has no chrome above it, so there the top of the frame is the top of the
   * list.
   */
  stickyTop: string;
}) {
  const priceColumn = priceColumnWidth(rows);
  const style: PriceColumnStyle | undefined = priceColumn
    ? { "--price-col": priceColumn }
    : undefined;
  const hasPrices = priceColumn !== null;
  const days: { key: string; rows: WeekLedgerRow[] }[] = [];
  for (const row of rows) {
    const day = days.at(-1);
    if (day && day.key === row.dayKey) day.rows.push(row);
    else days.push({ key: row.dayKey, rows: [row] });
  }
  return (
    // `-mb-4 sm:-mb-5` hands back the last row's lower room — its `py-4 sm:py-5`, kept for the
    // hover fill and unpainted at rest — so whatever follows measures from the last row's words.
    <ul className="-mb-4 flex flex-col sm:-mb-5" aria-label={listLabel} style={style}>
      {days.map((day) => {
        const first = day.rows[0];
        if (!first) return null;
        const gone = departedSummary ? day.rows.filter((row) => row.departed) : [];
        const rest = day.rows.filter((row) => !gone.includes(row));
        const anchorId = dayAnchorId(day.key);
        return (
          <Fragment key={day.key}>
            <DayRule parts={first.dayParts} stickyTop={stickyTop} />
            {gone.length > 0 && departedSummary ? (
              <DepartedFold
                rows={gone}
                summary={departedSummary(gone.length)}
                priceColumn={hasPrices}
                anchorId={anchorId}
              />
            ) : null}
            {rest.map((row, index) => (
              <Row
                key={row.id}
                row={row}
                priceColumn={hasPrices}
                anchorId={index === 0 && gone.length === 0 ? anchorId : undefined}
              />
            ))}
          </Fragment>
        );
      })}
    </ul>
  );
}

/**
 * **A day's departed boats, folded into one quiet line**. Boats that left this morning are not a
 * choice any more, and three gray rows each saying "already sailed" filled a phone's first screen.
 */
function DepartedFold({
  rows,
  summary,
  priceColumn,
  anchorId,
}: {
  rows: readonly WeekLedgerRow[];
  summary: string;
  priceColumn: boolean;
  anchorId: string;
}) {
  return (
    <li id={anchorId} className="scroll-mt-16">
      <details className="group/fold">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm text-muted focus-visible:focus-ring-inset [&::-webkit-details-marker]:hidden">
          {summary}
          <DisclosureCaret direction="down" className="text-muted group-open/fold:rotate-180" />
        </summary>
        <ul className="flex flex-col">
          {rows.map((row) => (
            <Row key={row.id} row={row} priceColumn={priceColumn} />
          ))}
        </ul>
      </details>
    </li>
  );
}

/** **The ledger's columns, which its skeleton draws on too**. */
export const WEEK_ROW_BOX_CLASS =
  "-mx-3 flex flex-col gap-2 px-3 py-4 sm:mx-0 lg:flex-row lg:gap-4 sm:px-4 sm:py-5";
/** The row's time rail, wide enough for an eight-digit range. */
export const WEEK_TIME_RAIL_CLASS = "shrink-0 lg:w-44";
/** The day rule's numeral: two tabular digits wide whatever the day. */
export const DAY_NUMERAL_CLASS = `${FIGURE_LARGE_CLASS} min-w-[2ch] leading-none`;
/** The day rule's weekday-over-month column, as wide as the longest label. */
export const DAY_LABEL_COLUMN_CLASS = "flex min-w-14 flex-col justify-center leading-tight";

/**
 * The day header as a calendar block — a numeral a reader catches mid-scroll,
 * answering "which day can I go?" faster than a sentence-case date. Sticky, so
 * mid-list the rows under a thumb always belong to a named day.
 *
 * Presentational: every row's own stretched-link label already speaks its full
 * date, so a screen reader loses nothing and the announced item count stays the
 * number of bookable departures.
 *
 * **Each part stands in a fixed column**, so every rule's hairline starts at one
 * x (pixel-craft class 3). Shrink-wrapped, the hairline started 15px past each
 * weekday's own ink — nine rules 9px apart at 1280 — and a one-digit day would
 * have pulled its weekday and hairline 19px further left. The numeral's box is
 * two tabular digits (`2ch`); the weekday column holds the longest label either
 * locale prints, es-ES "SEPT" (about 51px with its tracking; en-US "MON" is 46).
 * `loading.tsx` draws its rule on the same columns.
 */
function DayRule({ parts, stickyTop }: { parts: WeekLedgerRow["dayParts"]; stickyTop: string }) {
  return (
    <li
      role="presentation"
      aria-hidden="true"
      className={`sticky ${stickyTop} z-20 mt-8 flex items-center gap-3 bg-background pt-2 pb-3 first:mt-0`}
    >
      <span className={DAY_NUMERAL_CLASS}>{parts.day}</span>
      <span className={DAY_LABEL_COLUMN_CLASS}>
        <span className="text-base font-bold tracking-[0.18em] uppercase">{parts.weekday}</span>
        <span className="text-base font-medium tracking-[0.18em] text-muted uppercase">
          {parts.month}
        </span>
      </span>
      <span className="h-px flex-1 bg-border" />
    </li>
  );
}

/**
 * **A fact on the meta line is one box**, so the line breaks at a " · " between facts and a fact
 * moves to the next line whole.
 */
const FACT = "inline-block whitespace-normal";

/** Where `DayJumpStrip` lands for one day: the day's first row, never its sticky rule. */
export function dayAnchorId(dayKey: string): string {
  return `day-${dayKey}`;
}

function Row({
  row,
  priceColumn,
  anchorId,
}: {
  row: WeekLedgerRow;
  priceColumn: boolean;
  /** Set on a day's first row, the target of the day strip's link. */
  anchorId?: string;
}) {
  const meta: ReactNode[] = [];
  // The shop's own word leads the line, before the course and the site: it is
  // what the reader is scanning for once they have tapped a lens, and it is the
  // one fragment on the row written by the shop rather than by DiveDay.
  if (row.lens)
    meta.push(
      <span key="lens" className={FACT}>
        {row.lens}
      </span>,
    );
  if (row.course) {
    // The course's name is a box of its own inside the fact, so a fact too long
    // for the line breaks after "Course session ·" rather than inside the name.
    meta.push(
      <span key="course" className={`${FACT} font-medium text-primary`}>
        {row.course.label} ·{" "}
        <Link
          href={row.course.href}
          className={`${FACT} relative z-10 underline-offset-2 hover:underline focus-visible:underline`}
        >
          {row.course.title}
        </Link>
      </span>,
    );
  }
  if (row.site)
    meta.push(
      <span key="site" className={FACT}>
        {row.site}
      </span>,
    );
  for (const marker of row.requirements)
    meta.push(
      <span key={`req-${marker}`} className={FACT}>
        {marker}
      </span>,
    );
  if (row.aboveLevel) {
    meta.push(
      <span key="above" className={`${FACT} font-medium text-warning-strong`}>
        {row.aboveLevel}
      </span>,
    );
  }
  // Quiet, never disabled: the row still navigates and every control stays reachable.
  const quiet = row.capacityTone === "full" || row.aboveLevel !== null || row.insufficientSeats;
  return (
    <li id={anchorId} className={anchorId ? "scroll-mt-16" : undefined}>
      <div
        className={`${WEEK_ROW_BOX_CLASS} group relative rounded-lg transition-colors hover:bg-surface has-[>a:focus-visible]:bg-surface lg:items-baseline`}
      >
        {/* The ring is drawn inside the row: below `sm` the row bleeds
            `-mx-3` into a 16px gutter, 4px from the screen's edge, which cut
            the outset ring by a pixel on each side. `scroll-mt-16` keeps a
            focused row clear of the day rule pinned over the list (60px, and
            4px): the page's scroll inset clears only the chrome above it, so a
            row focused 56–116px down stayed under its own rule. */}
        <Link
          href={row.href}
          className="absolute inset-0 z-0 rounded-inset scroll-mt-16 focus-visible:focus-ring-inset"
          aria-label={row.linkLabel}
        />
        <div className={WEEK_TIME_RAIL_CLASS}>
          <p
            className={`text-base font-semibold tabular-nums whitespace-nowrap${quiet ? " text-muted" : ""}`}
          >
            {row.timeRange}
          </p>
        </div>
        <div className="flex min-w-0 flex-1 gap-3">
          {row.photoUrl ? (
            <StoredPhoto
              src={row.photoUrl}
              alt=""
              className="pointer-events-none size-16 shrink-0 rounded-inset"
              sizes="64px"
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <h3
              className={`text-base font-semibold group-hover:text-primary${quiet ? " text-muted" : ""}`}
            >
              {row.title}
            </h3>
            {meta.length > 0 ? (
              <p className="mt-1 text-sm text-muted">
                {byPlace(meta, (part, index) => (
                  // The dot rides on the fact before it (no-break space), so no
                  // wrapped line opens with "·".
                  <>
                    {index > 0 ? "\u00a0· " : null}
                    {part}
                  </>
                ))}
              </p>
            ) : null}
            {row.fact ? (
              <p data-schedule-fact className="mt-1 line-clamp-2 text-base text-muted">
                {row.fact}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <p className="text-base text-muted tabular-nums">{row.capacityText}</p>
          {priceColumn ? (
            <p
              className={`text-base font-semibold tabular-nums lg:min-w-(--price-col) lg:text-end${row.price ? "" : " max-lg:hidden"}`}
            >
              {row.price}
            </p>
          ) : null}
          <DoorChevron className="ms-auto transition-transform group-hover:translate-x-0.5" />
        </div>
      </div>
    </li>
  );
}
