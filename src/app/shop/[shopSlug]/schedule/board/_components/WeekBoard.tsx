"use client";

import type { WeekSpan } from "./week-span";

export type { WeekSpan } from "./week-span";

import Link from "next/link";
import type { ReactNode } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { buttonClass } from "@/components/ui/button";
import { GroupLabel, groupLabelClass } from "@/components/ui/group-label";
import { FIGURE_INLINE_CLASS } from "@/components/ui/typography";
import { WeekPager } from "@/components/ui/week-pager";
import { fill } from "@/i18n/fill";
import { isUsualCrew, mostCommonCrew } from "@/lib/crew-and-boats/usual-crew";
import type { WeekAsk } from "./builder-types";
import { CopyLastYear, LastYearTally, type LastYearWeekView } from "./CopyLastYear";
import { WeekBoat, type WeekBoatBoard } from "./WeekBoat";
import type { ConflictFlagCopy, WeekConflictCounts } from "./week-flags";
import { WEEK_DAY_GRID_CLASS, WEEK_EMPTY_DAY_CLASS } from "./week-geometry";
import { weekRows } from "./week-rows";

/**
 * What every departure the grid draws — a day cell or a spanning course bar — has to say about
 * itself, because both of them open the *same* move, copy and remove panels and carry the same
 * price flag.
 */
export type WeekDeparture = {
  tripId: string;
  /** `YYYY-MM-DD` in the shop's timezone. */
  dateIso: string;
  /** `HH:mm`, for the move/copy panels this departure can open. */
  startTime: string;
  title: string;
  /** How many days it runs; 1 for a day cell, 2+ for a span. */
  dayCount: number;
  status: "upcoming" | "sailed";
  /** No price has ever been set — the quieter of the two marks a departure carries. */
  unpriced: boolean;
  /**
   * A rehearsal departure (ADR 20261012-rehearsal-departures): it wears its
   * own mark in the flag's slot and is never asked for a price.
   */
  rehearsal: boolean;
  /**
   * The boat is back and somebody on its list was never counted (DOM-H3) — **the loudest thing this
   * board can say**, and it outranks the price flag rather than stacking with it.
   */
  rollCallOpen: { diveNumber: number; uncounted: number } | null;
  /** Dock sightings and people booked twice, for a person to sort out (`ConflictFlag`). */
  conflicts?: WeekConflictCounts | null;
  /**
   * "Marcus Webb away Sat, Oct 17 – Sun, Oct 18": rostered people who said they are away on a day
   * this departure meets, preformatted.
   */
  crewAway?: string | null;
  /** "{title}, {day} {time}" — what names this departure to a screen reader. */
  ref: string;
};

/** The seats behind a departure's bar. */
export type WeekSeats = { booked: number; capacity: number };

/** One departure on a day's row. */
export type WeekEntry = WeekDeparture & {
  /** Preformatted departure time, e.g. "7:00 AM". */
  time: string;
  seats: WeekSeats;
  /** "10 of 12", printed beside the bar. */
  seatsLabel: string;
  /** "Molasses Reef · Mantis II · $95", or "Sailed" for a boat already home. */
  meta: string;
  /**
   * **Who is crewing this departure**, in the shop's own order — lead first.
   * Empty means nobody is assigned, which is the gap the board
   * exists to show and never the same thing as "the usual people".
   *
   * It is the whole assignment rather than a formatted sentence, because the
   * row does not decide on its own whether to print it: `mostCommonCrew` votes
   * over the week and only the departures that differ from the habit say
   * anything. A pre-joined string could not be compared.
   *
   * Null when the shop keeps no crew schedule (`shops.crew_schedule_enabled`):
   * the row prints no crew line at all, rather than "nobody yet" on every boat.
   */
  crew: string[] | null;
};

type WeekDay = {
  dateIso: string;
  /** Preformatted: "Mon", "24", and the whole date for a screen reader. */
  weekday: string;
  dayNumber: string;
  label: string;
  isToday: boolean;
  /** The shop's own calendar day is already behind this one. */
  isPast: boolean;
  /**
   * "More departures than boats", or one hull in two places — the board's own question, asked of
   * this column.
   */
  boatWarning: string | null;
  entries: WeekEntry[];
};

/** Everything the week grid needs, assembled server-side. */
export type BuilderWeek = LastYearWeekView & {
  ariaLabel: string;
  /** "Aug 24 – 30, 2026". */
  rangeLabel: string;
  previousHref: string;
  nextHref: string;
  /** Null while the board is already showing the current week. */
  thisWeekHref: string | null;
  /** Every departure still to sail in this week is unpriced. */
  allUnpriced: boolean;
  /** Where the next departure is, when *this* week has none. */
  nextDeparture: { label: string; href: string } | null;
  words: { previous: string; next: string; thisWeek: string; today: string };
  /**
   * "62 of 84 seats" — the one number a shop asks a week for, formatted for the reader from
   * `weekSeatTally` (`src/lib/trips/week-seats.ts`).
   */
  seatTally: string;
  days: WeekDay[];
  spans: WeekSpan[];
  /**
   * **The days in this week nobody put a boat on, that somebody asked for**
   * (ADR 20260919-one-idea, slice 23f — "a request is a day someone asked for,
   * drawn as a ghost on the week"). Empty when there are none, and the section
   * does not render.
   */
  asked: WeekAsk[];
  /** "2 days" — how many are below, said once at the section's head. */
  askedCount: string;
};

/**
 * The words the week needs, named once so the three components that draw a
 * row cannot take three different subsets of them.
 */
export type WeekBoardCopy = {
  add: string;
  addDepartureOnDay: string;
  rowActionsAria: string;
  move: string;
  moveAria: string;
  copy: string;
  copyAria: string;
  remove: string;
  removeAria: string;
  noPriceSet: string;
  noPriceSetAria: string;
  noPriceSetAll: string;
  rehearsal: string;
  rollCallOpen: string;
  rollCallOpenAria: string;
  /** What a day with nothing on it says, because a blank row is just a gap. */
  noBoats: string;
  /**
   * "{first} to {last}": a run of days gone by with no boats, folded into one
   * row, named whole for a screen reader.
   */
  quietDays: string;
  /** The heading over the days somebody asked for. */
  asked: string;
  /** The act that answers one — the Requests page's own word for it. */
  addDeparture: string;
  /** "Crew:" — the lead-in on the one line a departure prints about its people. */
  crewLabel: string;
  /** What stands where the names would be when nobody is assigned. */
  crewNobodyYet: string;
} & ConflictFlagCopy;

/** The three acts a departure still to sail can take from its row. */
export type RowActionKind = "move" | "copy" | "remove";

/** A form the builder has open, and the row or day it opens under. */
export type WeekPanel =
  | { under: "departure"; tripId: string; node: ReactNode }
  | { under: "day"; dateIso: string; node: ReactNode };

/** "None of these has a price yet", once. */
function AllUnpricedNotice({ children, className = "" }: { children: string; className?: string }) {
  return (
    <p
      className={`mt-4 rounded-inset border border-warning/40 bg-surface p-4 text-sm font-medium text-warning ${className}`.trim()}
    >
      {children}
    </p>
  );
}

/**
 * The staff board as a **week** — seven columns, one per day, at `xl` (1280px)
 * and up only. Below that the vertical day stream renders instead, unchanged
 * (H-20260827-clearwater-week-board-roadmap).
 *
 * **This component must not drift from ADR
 * 20260827-clearwater-surface-language, decision 5**, which is what it exists
 * to satisfy: a week of departures read as seven columns rather than as
 * ~2,700px of scroll, a multi-day course drawn once as a spanning bar rather
 * than once per day it covers, today marked, past days set down. The
 * cursor-paged stream underneath is a different reading of the same rows and
 * keeps its own contract; this pages by `?week=` (`src/lib/crew-and-boats/week-board.ts`) and
 * the two deliberately never mix.
 *
 * Nothing here holds state. The disclosures a cell opens — the day's add
 * panel, a departure's move/copy/remove — are the board's own, keyed by kind
 * and trip so a control in this grid hands focus back to itself.
 */
/**
 * **The week, as a run of days.** ADR 20260919-one-idea, decision I · Tide,
 * slice 23f: "the week is a pinch". Each day is a row holding its boats, and
 * each boat a time, a bar that fills with the seats sold, and the count.
 *
 * **Rows, because seven columns were the wrong shape for the data.** A seeded
 * week sails on two days, so five of the seven columns were empty whitespace
 * holding a grid open, and the two that had boats got 150px each — which is
 * why the titles in them had to be clamped and why the meta had to be capped
 * and clipped. As rows, an empty day is one line saying "No boats" and a boat
 * has the full measure.
 *
 * **Still `xl` and up for now, and that is the half of the slice still to
 * come.** Rows need no breakpoint — a day is a row on a phone and a row on a
 * desk — so this is meant to become the board's one reading and the
 * `xl:hidden` day stream is meant to go. That deletion is its own commit: the
 * stream owns the cursor paging that reaches past this week, and what happens
 * to a reader who was scrolling forward through departures is a product
 * question, not a layout one. Until then the two compositions stay as they
 * were, panels rendered once outside both.
 */
export function WeekBoard({
  week,
  canConfigure,
  shopSlug,
  openKey,
  onToggle,
  onChoose = () => {},
  onCloseMenu = () => {},
  registerToggle,
  panel = null,
  copy,
}: {
  week: BuilderWeek;
  canConfigure: boolean;
  shopSlug: string;
  openKey: string | null;
  onToggle: (key: string) => void;
  /** A row's "⋯" list chose an act: open that act's panel under the row. */
  onChoose?: (kind: RowActionKind, tripId: string) => void;
  /** Closes whichever "⋯" list is open; referentially stable. */
  onCloseMenu?: () => void;
  registerToggle: (key: string) => (el: HTMLButtonElement | null) => void;
  /**
   * **The open form, and where it belongs.** A departure's move, copy or remove renders under that
   * departure's row, and a day's add under that day's boats — where the reader's eye already is.
   */
  panel?: WeekPanel | null;
  copy: WeekBoardCopy;
}) {
  // A course is drawn once, on the day it starts — `startColumn` is 1-based, and a course that
  // began before this week is clamped to column 1 by the page.
  const spansByDay = new Map<string, WeekSpan[]>();
  for (const span of week.spans) {
    const dayIso = week.days[span.startColumn - 1]?.dateIso ?? week.days[0]?.dateIso;
    if (!dayIso) continue;
    spansByDay.set(dayIso, [...(spansByDay.get(dayIso) ?? []), span]);
  }
  // **The habit this week runs with**, voted on here rather than handed down, so nothing can pass
  // the grid a `usual` that disagrees with the rows it is about to draw (the rule is
  // `src/lib/crew-and-boats/usual-crew.ts`).
  const usualCrew = mostCommonCrew(
    week.days
      .flatMap((day) => day.entries)
      .flatMap((entry) => (entry.crew ? [{ crew: entry.crew }] : [])),
  );
  const board: WeekBoatBoard = {
    hasUsualCrew: usualCrew !== null,
    shopSlug,
    canConfigure,
    openKey,
    onToggle,
    onChoose,
    onCloseMenu,
    registerToggle,
    copy,
  };

  return (
    // `data-week-board` is the copy-free hook a test asks "is the board here?" with.
    <section data-week-board="" aria-label={week.ariaLabel}>
      <div
        data-week-line=""
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border pb-3"
      >
        <WeekPager
          rangeLabel={week.rangeLabel}
          previousHref={week.previousHref}
          nextHref={week.nextHref}
          thisWeekHref={week.thisWeekHref}
          words={week.words}
        />
        <div className="flex items-center gap-x-2">
          <p data-week-seat-tally="" className="text-sm text-muted tabular-nums">
            {week.seatTally}
          </p>
          <LastYearTally text={week.lastYearTally} />
        </div>
      </div>

      {week.allUnpriced ? <AllUnpricedNotice>{copy.noPriceSetAll}</AllUnpricedNotice> : null}

      <div className="flex flex-col">
        {weekRows(week.days, (day) => day.entries.length === 0 && !spansByDay.has(day.dateIso)).map(
          (row) => {
            if (row.kind === "quiet") {
              // **Days gone by with nothing on them, said once**: "MON–FRI · No boats" rather than
              // five rows to scroll past on a Saturday.
              const first = row.days[0];
              const last = row.days[row.days.length - 1];
              if (!first || !last) return null;
              return (
                <div
                  key={`quiet:${first.dateIso}`}
                  data-week-quiet-days=""
                  className="border-b border-border"
                >
                  <div className={WEEK_DAY_GRID_CLASS}>
                    <h2 className="py-2">
                      <span className="sr-only">
                        {fill(copy.quietDays, { first: first.label, last: last.label })}
                      </span>
                      <span
                        aria-hidden="true"
                        className={`${groupLabelClass("muted")} flex min-h-8 items-center whitespace-nowrap`}
                      >
                        {first.weekday}–{last.weekday}
                      </span>
                    </h2>
                    <div className="min-w-0">
                      <div className={WEEK_EMPTY_DAY_CLASS}>
                        <p className="text-sm text-muted">{copy.noBoats}</p>
                      </div>
                    </div>
                  </div>
                </div>
              );
            }
            const { day } = row;
            const spans = spansByDay.get(day.dateIso) ?? [];
            const empty = day.entries.length === 0 && spans.length === 0;
            // Never on a day that has already been: a departure is put on the
            // board, and the board is ahead.
            const addButton =
              canConfigure && !day.isPast ? (
                <Link
                  href={`/shop/${shopSlug}/schedule/board?add=1&date=${encodeURIComponent(day.dateIso)}&week=${encodeURIComponent(day.dateIso)}`}
                  aria-label={fill(copy.addDepartureOnDay, { day: day.label })}
                  className={buttonClass({
                    variant: "ghost",
                    size: "sm",
                    className: "shrink-0",
                  })}
                >
                  <span aria-hidden="true">+</span> {copy.add}
                </Link>
              ) : null;
            const panelUnder = (tripId: string) =>
              panel?.under === "departure" && panel.tripId === tripId ? panel.node : null;
            const boatRow = (
              departure: WeekDeparture,
              row: Pick<WeekEntry, "seats" | "seatsLabel" | "meta"> & {
                time: string | null;
                runs: string | null;
                crewLine: { names: string } | null;
              },
            ) => (
              <li key={departure.tripId}>
                <WeekBoat
                  departure={departure}
                  seats={row.seats}
                  seatsLabel={row.seatsLabel}
                  meta={row.meta}
                  time={row.time}
                  runs={row.runs}
                  crewLine={row.crewLine}
                  board={board}
                />
                {panelUnder(departure.tripId) ? (
                  <div className="px-2 pb-3">{panelUnder(departure.tripId)}</div>
                ) : null}
              </li>
            );
            return (
              <div data-week-day={day.dateIso} key={day.dateIso} className="border-b border-border">
                <div className={`${WEEK_DAY_GRID_CLASS}`}>
                  <h2
                    id={`week-day-${day.dateIso}`}
                    className="sticky top-(--chrome-h) z-10 self-start bg-background py-2"
                  >
                    <span className="sr-only">{day.label}</span>
                    <span aria-hidden="true" className="flex min-h-8 items-center gap-1.5">
                      <span
                        className={`${groupLabelClass(day.isToday ? "primary" : "muted")} w-8 shrink-0`}
                      >
                        {day.weekday}
                      </span>
                      <span
                        className={`${FIGURE_INLINE_CLASS} ${
                          day.isToday
                            ? "flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                            : day.isPast
                              ? "text-muted"
                              : ""
                        }`}
                      >
                        {day.dayNumber}
                      </span>
                    </span>
                  </h2>
                  <div className="min-w-0">
                    {day.boatWarning ? (
                      <p className="flex items-start gap-1.5 px-2 pt-2 text-xs font-medium text-warning">
                        <DiveDayIcon name="warning" className="mt-0.5 size-3.5 shrink-0" />
                        <span>{day.boatWarning}</span>
                      </p>
                    ) : null}
                    <ul aria-labelledby={`week-day-${day.dateIso}`} className="flex flex-col">
                      {spans.map((span) =>
                        boatRow(span, {
                          seats: span.seats,
                          seatsLabel: span.seatsLabel,
                          meta: span.meta,
                          time: span.time,
                          runs: span.runsLabel,
                          crewLine: null,
                        }),
                      )}
                      {day.entries.map((entry) =>
                        boatRow(entry, {
                          seats: entry.seats,
                          seatsLabel: entry.seatsLabel,
                          meta: entry.meta,
                          time: entry.time,
                          runs: null,
                          crewLine:
                            entry.crew === null || isUsualCrew(entry.crew, usualCrew)
                              ? null
                              : { names: entry.crew.join(", ") },
                        }),
                      )}
                    </ul>
                    {empty ? (
                      <div className={WEEK_EMPTY_DAY_CLASS}>
                        <p className="text-sm text-muted">{copy.noBoats}</p>
                        {addButton ? <div className="-my-1.5 -me-2">{addButton}</div> : null}
                      </div>
                    ) : addButton ? (
                      <div className="px-2 pb-1">
                        <div className="-ms-3">{addButton}</div>
                      </div>
                    ) : null}
                    {panel?.under === "day" && panel.dateIso === day.dateIso ? (
                      <div className="px-2 pb-3">{panel.node}</div>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          },
        )}
      </div>

      {week.asked.length > 0 ? (
        <section aria-labelledby="week-asked" className="mt-8">
          <div className="border-b border-border pb-2">
            <GroupLabel id="week-asked" meta={week.askedCount}>
              {copy.asked}
            </GroupLabel>
          </div>
          <ul className="flex flex-col">
            {week.asked.map((ask) => (
              <li
                key={ask.dateIso}
                // On the section's own edges: the row paints no fill, so it keeps no room for one,
                // and its words start where "ASKED FOR" does.
                className="flex items-center gap-3 border-b border-border py-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm leading-snug font-semibold">{ask.lead}</p>
                  <p className="mt-0.5 text-sm text-muted line-clamp-2">{ask.who}</p>
                </div>
                {canConfigure ? (
                  <Link
                    href={ask.href}
                    // `flush`: its word ends on the column, under the count
                    // it answers, not 12px inside it.
                    className={buttonClass({
                      variant: "ghost",
                      size: "sm",
                      flush: true,
                      className: "shrink-0",
                    })}
                  >
                    {copy.addDeparture}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <CopyLastYear copy={canConfigure ? week.copyLastYear : null} />
      {week.nextDeparture ? (
        <p className="px-2 py-6 text-sm text-muted">
          <Link href={week.nextDeparture.href} scroll={false} className="hover:underline">
            {week.nextDeparture.label}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
