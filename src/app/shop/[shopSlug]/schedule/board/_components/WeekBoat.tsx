import Link from "next/link";
import { useRef } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { MENU_PANEL, menuRowClass } from "@/components/ui/menu";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { useMenuDismissal } from "@/components/useMenuDismissal";
import { fill } from "@/i18n/fill";
import { isSoldOut, seatFill } from "@/lib/trips/week-seats";
import type { RowActionKind, WeekBoardCopy, WeekDeparture, WeekSeats } from "./WeekBoard";
import { ConflictFlag, FLAG_CLASS, RollCallFlag } from "./week-flags";
import { WEEK_ROW_BOX_CLASS } from "./week-geometry";

/**
 * **Move / copy / remove, dropped from the "⋯" itself.** A course bar wears
 * the same one as a boat: the bar replaces the entries for the days it owns,
 * so without it a multi-day course could not be moved at all. A boat already
 * home is refused all three by `src/db/trips/trips-schedule.ts`, so it is offered
 * none.
 *
 * **The list opens under the button that opened it.** It used to render as a
 * strip at the foot of the whole week and take focus there, so a tap on a
 * Friday "⋯" scrolled the page 700px to a bar that named the departure in
 * words, and the row the reader was looking at sat off screen above it. A
 * second tap on the same "⋯" re-opened the strip instead of closing it: the
 * outside-tap listener did not count the trigger as inside.
 *
 * The trigger and the list share one root, so `useMenuDismissal` treats a tap
 * on either as inside: the trigger's own click is the only thing that
 * toggles. Escape and an outside tap close it as every staff menu does.
 */
function RowActions({
  departure,
  open,
  onToggle,
  onChoose,
  onClose,
  registerToggle,
  copy,
  className,
}: {
  departure: WeekDeparture;
  open: boolean;
  onToggle: (key: string) => void;
  onChoose: (kind: RowActionKind, tripId: string) => void;
  /** Closes this list, and only this list; referentially stable. */
  onClose: () => void;
  registerToggle: (key: string) => (el: HTMLButtonElement | null) => void;
  copy: Pick<
    WeekBoardCopy,
    "rowActionsAria" | "move" | "moveAria" | "copy" | "copyAria" | "remove" | "removeAria"
  >;
  className: string;
}) {
  const key = `menu:${departure.tripId}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useMenuDismissal({ open, close: onClose, inside: [rootRef], returnFocus: triggerRef });
  const register = registerToggle(key);
  const items: { kind: RowActionKind; label: string; aria: string }[] = [
    { kind: "move", label: copy.move, aria: copy.moveAria },
    { kind: "copy", label: copy.copy, aria: copy.copyAria },
    { kind: "remove", label: copy.remove, aria: copy.removeAria },
  ];
  return (
    // `data-row-menu` is the copy-free hook a spec asks "is this list open?" with.
    <div ref={rootRef} className={`${open ? "z-30" : "z-10"} relative ${className}`.trim()}>
      <button
        type="button"
        ref={(el) => {
          triggerRef.current = el;
          register(el);
        }}
        onClick={() => onToggle(key)}
        aria-expanded={open}
        aria-label={fill(copy.rowActionsAria, { ref: departure.ref })}
        className={buttonClass({ variant: "ghost", size: "icon-sm" })}
      >
        <DiveDayIcon name="more" className="size-4" />
      </button>
      {open ? (
        <div
          data-row-menu={departure.tripId}
          className={`absolute end-0 top-full mt-1 w-40 animate-scale-in ${MENU_PANEL}`}
        >
          {items.map((item, index) => (
            <button
              key={item.kind}
              type="button"
              // The first act takes focus, so a keyboard reader lands in the
              // list they opened, and Escape hands it back to the "⋯".
              ref={index === 0 ? focusOnMount : undefined}
              onClick={() => onChoose(item.kind, departure.tripId)}
              aria-label={fill(item.aria, { ref: departure.ref })}
              className={menuRowClass(item.kind === "remove" ? "danger" : "quiet", {
                gutter: false,
              })}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function focusOnMount(el: HTMLElement | null) {
  el?.focus({ preventScroll: true });
}

/**
 * The quieter toned mark, and only while the departure can still be booked.
 * Glyph and word together: hue is never the whole signal. It is absent when
 * the week's warning has collapsed into the banner above the grid — the
 * caller decides that, once, over the whole week — and when the roll-call
 * flag above has the slot.
 */
function PriceFlag({
  departure,
  shopSlug,
  copy,
}: {
  departure: WeekDeparture;
  shopSlug: string;
  copy: { noPriceSet: string; noPriceSetAria: string };
}) {
  return (
    <Link
      href={`/shop/${shopSlug}/trips/${departure.tripId}?view=edit#details`}
      aria-label={fill(copy.noPriceSetAria, { ref: departure.ref })}
      className={`${FLAG_CLASS} text-warning-strong`}
    >
      <DiveDayIcon name="warning" className="size-3.5" />
      {copy.noPriceSet}
    </Link>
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
 * **A departure's seats: a bar and its count.** Tide's week is a run of days
 * and each boat on one is a time, this, and the count (ADR 20260919-one-idea,
 * decision I · Tide, slice 23f).
 *
 * The bar is `aria-hidden` and the count beside it is not: the words are the
 * half that survives a reader who cannot see a fill, and a bar that also
 * announced itself would say one fact twice. They sit together at the row's
 * end, so a column of departures reads as one column of fills and counts.
 * Below `sm` the bar gives its room to the title and the count stands alone.
 *
 * A sailed boat's bar is set down in the same muted ink its time and title
 * wear, rather than a fourth colour: the row already says "Sailed".
 */
function Seats({ seats, label, sailed }: { seats: WeekSeats; label: string; sailed: boolean }) {
  return (
    <div className="flex min-h-8 shrink-0 items-center gap-2">
      <ProgressBar
        aria-hidden="true"
        className="hidden h-1.5 w-16 shrink-0 sm:block"
        segments={[
          {
            key: "sold",
            fraction: seatFill(seats),
            // Sold out is a win worth noticing, the same call
            // `TripCapacityBadge` makes: "success" stands out where the
            // ordinary fill recedes. Never the only carrier — the count says
            // 12 of 12.
            className: sailed ? "bg-border-strong" : isSoldOut(seats) ? "bg-success" : "bg-primary",
          },
        ]}
      />
      <p className="text-sm whitespace-nowrap text-muted tabular-nums sm:min-w-14 sm:text-end">
        {label}
      </p>
    </div>
  );
}

/** What every departure row on the week reads, built once by `WeekBoard`. */
export type WeekBoatBoard = {
  /** Whether the week has a habit at all — decides the line's ink, not its presence. */
  hasUsualCrew: boolean;
  shopSlug: string;
  canConfigure: boolean;
  openKey: string | null;
  onToggle: (key: string) => void;
  onChoose: (kind: RowActionKind, tripId: string) => void;
  onCloseMenu: () => void;
  registerToggle: (key: string) => (el: HTMLButtonElement | null) => void;
  copy: WeekBoardCopy;
};

/**
 * One departure on a day's row — a boat, or a multi-day course on the day it
 * starts. Both wear the same move/copy/remove menu and the same flags, which
 * is what `WeekDeparture` exists to make unrepresentable otherwise.
 *
 * **Time, then what it is, then how full.** From `md` up the row is four
 * columns: the time in a slot sized for "12:00 PM" (so every title starts at
 * one x), the title over its facts, the seats, and the "⋯". Below `md` the
 * time, the seats and the "⋯" share the first line and the title and its
 * facts take the row's whole measure under them, because a phone has no room
 * for a title between a time and a count.
 *
 * The title leads, not the facts. The row used to open on the seat bar and a
 * run of facts — "Molasses Reef · Mantis I · 9 of 12 · $95" — with the name
 * of the trip underneath it, so the line a reader scans for was the second
 * one on every row.
 */
export function WeekBoat({
  board,
  departure,
  seats,
  seatsLabel,
  meta,
  time,
  runs,
  crewLine,
}: {
  board: WeekBoatBoard;
  departure: WeekDeparture;
  seats: WeekSeats;
  seatsLabel: string;
  meta: string;
  /** The departure or first course session, preformatted in the shop timezone. */
  time: string | null;
  /** "3 days", on a course that owns more than the day it starts. */
  runs: string | null;
  /**
   * The crew to print, or null to print nothing — the caller has already
   * asked `isUsualCrew`, so this row never re-decides it. `names` is empty for
   * a departure nobody is assigned to, which is a line that renders and not a
   * line that is skipped.
   *
   * **A course bar passes null.** Its `meta` already names who is teaching it
   * (`instructorName`), and a bar that also carried a crew line would say one
   * fact twice on the one shape that has no hull to be about.
   */
  crewLine: { names: string } | null;
}) {
  const {
    hasUsualCrew,
    shopSlug,
    canConfigure,
    openKey,
    onToggle,
    onChoose,
    onCloseMenu,
    registerToggle,
    copy,
  } = board;
  const sailed = departure.status === "sailed";
  const actions = canConfigure && !sailed;
  return (
    // **The row is the departure's door** (pixel-craft class 7) — the ledger
    // row's construction (`LedgerRow`, src/components/ui/ledger.tsx): a
    // stretched link, last in the row, named by the title, over a row that
    // hovers and presses as one. What else in the row is a control — the
    // "⋯", a flag — stands above the door (`z-10`).
    <div
      className={`group/boat pressable-row relative ${WEEK_ROW_BOX_CLASS} hover:bg-surface has-[a:focus-visible]:bg-surface`}
    >
      <div
        data-week-row-grid=""
        className={`grid w-full items-start gap-x-3 ${
          canConfigure
            ? "grid-cols-[minmax(0,1fr)_auto_auto] md:grid-cols-[4.75rem_minmax(0,1fr)_auto_auto]"
            : "grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[4.75rem_minmax(0,1fr)_auto]"
        }`}
      >
        {/* The first line is 32px whatever is on it (pixel-craft class 1), so
            the rail's weekday and "No boats" beside it read level with it. */}
        <p
          className={`col-start-1 row-start-1 flex min-h-8 items-center text-base leading-tight font-semibold whitespace-nowrap tabular-nums ${sailed ? "text-muted" : ""}`}
        >
          {time}
        </p>
        <div className="col-span-full row-start-2 min-w-0 md:col-span-1 md:col-start-2 md:row-start-1 md:pt-1">
          {/* **Two lines, never one clipped one.** A week's titles share their
              prefix — "Dawn Two-Tank — …", "Morning Two-Tank — …" — so a
              truncation eats exactly the half that says which boat this is.

              **A course's length is in the title's own run** (pixel-craft
              class 8), so it follows the last word at every width, and it is
              never clamped: nothing else on its row says how long it runs. */}
          <p
            className={`text-base leading-snug font-semibold group-hover/boat:text-primary ${runs ? "" : "line-clamp-2"} ${sailed ? "text-muted" : ""}`}
          >
            {departure.title}
            {runs ? (
              <span className="ms-1.5 text-xs font-medium whitespace-nowrap text-primary tabular-nums">
                {runs}
              </span>
            ) : null}
          </p>
          {meta ? <p className="mt-0.5 text-sm text-muted">{meta}</p> : null}
          {/* **The one line a departure prints about its people**, and only
              when it is the exception (principle 9). It sheds the muted
              class where there *is* a habit — a line printed only when it
              differs should not read like the caption it replaced. "Nobody
              yet" is warning ink either way. */}
          {crewLine ? (
            <p className={`mt-0.5 text-sm ${hasUsualCrew ? "" : "text-muted"}`}>
              {crewLine.names ? (
                `${copy.crewLabel} ${crewLine.names}`
              ) : (
                <>
                  {copy.crewLabel}{" "}
                  <span className="font-medium text-warning">{copy.crewNobodyYet}</span>
                </>
              )}
            </p>
          ) : null}
          {/* **Rostered and away**, on boats and
              course bars alike and whatever the usual crew: the staffing
              week's warning, said where the departure is planned. */}
          {departure.crewAway ? (
            <p className="mt-0.5 flex items-start gap-1.5 text-sm font-medium text-warning">
              <DiveDayIcon name="warning" className="mt-0.5 size-3.5 shrink-0" />
              <span>{departure.crewAway}</span>
            </p>
          ) : null}
          {/* One slot, one grammar: an open head count outranks a missing
              price rather than stacking two marks on one row. */}
          {departure.rollCallOpen ? (
            <RollCallFlag
              departure={{ ...departure, rollCallOpen: departure.rollCallOpen }}
              shopSlug={shopSlug}
              copy={copy}
            />
          ) : departure.conflicts ? (
            <ConflictFlag departure={departure} shopSlug={shopSlug} copy={copy} />
          ) : departure.rehearsal ? (
            <Badge size="sm" className="mt-1">
              {copy.rehearsal}
            </Badge>
          ) : departure.unpriced && !sailed ? (
            <PriceFlag departure={departure} shopSlug={shopSlug} copy={copy} />
          ) : null}
        </div>
        <div className="col-start-2 row-start-1 md:col-start-3">
          <Seats seats={seats} label={seatsLabel} sailed={sailed} />
        </div>
        {actions ? (
          <RowActions
            departure={departure}
            open={openKey === `menu:${departure.tripId}`}
            onToggle={onToggle}
            onChoose={onChoose}
            onClose={onCloseMenu}
            registerToggle={registerToggle}
            copy={copy}
            // The "⋯" overhangs the 32px line by its excess (44 − 2 × 6).
            className="col-start-3 row-start-1 -my-1.5 -me-2 md:col-start-4"
          />
        ) : canConfigure ? (
          // A boat already home has no "⋯", and keeps its column empty so its
          // seats stand in the same column as every other row's.
          <span aria-hidden="true" className="col-start-3 row-start-1 -me-2 w-11 md:col-start-4" />
        ) : null}
      </div>
      {/* Last, so it paints over everything before it that is positioned, and
          under only what asks to be above it. `data-departure-door` is the
          copy-free hook a spec takes a departure by. */}
      <Link
        href={`/shop/${shopSlug}/trips/${departure.tripId}`}
        aria-label={departure.title}
        data-departure-door=""
        className="absolute inset-0 z-0 rounded-[inherit] focus-visible:focus-ring-inset"
      />
    </div>
  );
}
