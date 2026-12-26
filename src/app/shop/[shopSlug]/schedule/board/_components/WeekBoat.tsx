import Link from "next/link";
import { useRef } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { MENU_PANEL, menuRowClass } from "@/components/ui/menu";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { TapButton } from "@/components/ui/TapButton";
import { useMenuDismissal } from "@/components/useMenuDismissal";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isSoldOut, seatFill } from "@/lib/trips/week-seats";
import type { RowActionKind, WeekDeparture, WeekSeats } from "./WeekBoard";
import { ConflictFlag, FLAG_CLASS, RollCallFlag } from "./week-flags";
import { WEEK_ROW_BOX_CLASS } from "./week-geometry";

/**
 * **Move / copy / remove, dropped from the "⋯" itself.** A course bar wears the same one as a boat:
 * the bar replaces the entries for the days it owns, so without it a multi-day course could not be
 * moved at all.
 */
function RowActions({
  departure,
  open,
  onToggle,
  onChoose,
  onClose,
  registerToggle,
  className,
}: {
  departure: WeekDeparture;
  open: boolean;
  onToggle: (key: string) => void;
  onChoose: (kind: RowActionKind, tripId: string) => void;
  /** Closes this list, and only this list; referentially stable. */
  onClose: () => void;
  registerToggle: (key: string) => (el: HTMLButtonElement | null) => void;
  className: string;
}) {
  const t = useStaffTranslations();
  const key = `menu:${departure.tripId}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useMenuDismissal({ open, close: onClose, inside: [rootRef], returnFocus: triggerRef });
  const register = registerToggle(key);
  const items: { kind: RowActionKind; label: string; aria: string }[] = [
    {
      kind: "move",
      label: t("schedule.builder.move"),
      aria: t("schedule.builder.moveAria", { ref: departure.ref }),
    },
    {
      kind: "copy",
      label: t("schedule.builder.copy"),
      aria: t("schedule.builder.copyAria", { ref: departure.ref }),
    },
    {
      kind: "remove",
      label: t("schedule.builder.remove"),
      aria: t("schedule.builder.removeAria", { ref: departure.ref }),
    },
  ];
  return (
    // `data-row-menu` is the copy-free hook a spec asks "is this list open?" with.
    <div ref={rootRef} className={`${open ? "z-30" : "z-10"} relative ${className}`.trim()}>
      <TapButton
        ref={(el) => {
          triggerRef.current = el;
          register(el);
        }}
        onClick={() => onToggle(key)}
        aria-expanded={open}
        aria-label={t("schedule.builder.rowActionsAria", { ref: departure.ref })}
        className={buttonClass({ variant: "ghost", size: "icon-sm" })}
      >
        <DiveDayIcon name="more" className="size-4" />
      </TapButton>
      {open ? (
        <div
          data-row-menu={departure.tripId}
          className={`absolute end-0 top-full mt-1 w-40 animate-scale-in ${MENU_PANEL}`}
        >
          {items.map((item, index) => (
            <TapButton
              key={item.kind}
              // The first act takes focus, so a keyboard reader lands in the
              // list they opened, and Escape hands it back to the "⋯".
              ref={index === 0 ? focusOnMount : undefined}
              onClick={() => onChoose(item.kind, departure.tripId)}
              aria-label={item.aria}
              className={menuRowClass(item.kind === "remove" ? "danger" : "quiet", {
                gutter: false,
              })}
            >
              {item.label}
            </TapButton>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function focusOnMount(el: HTMLElement | null) {
  el?.focus({ preventScroll: true });
}

/** The quieter toned mark, and only while the departure can still be booked. */
function PriceFlag({ departure, shopSlug }: { departure: WeekDeparture; shopSlug: string }) {
  const t = useStaffTranslations();
  return (
    <Link
      href={`/shop/${shopSlug}/trips/${departure.tripId}?view=edit#details`}
      aria-label={t("schedule.builder.noPriceSetAria", { ref: departure.ref })}
      className={`${FLAG_CLASS} text-warning-strong`}
    >
      <DiveDayIcon name="warning" className="size-3.5" />
      {t("schedule.builder.noPriceSet")}
    </Link>
  );
}

/**
 * **A departure's seats: a bar and its count.** Tide's week is a run of days and each boat on one
 * is a time, this, and the count.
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
            // Sold out is a win worth noticing, the same call `TripCapacityBadge` makes: "success"
            // stands out where the ordinary fill recedes.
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
};

/** One departure on a day's row — a boat, or a multi-day course on the day it starts. */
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
   * The crew to print, or null to print nothing — the caller has already asked `isUsualCrew`, so
   * this row never re-decides it.
   */
  crewLine: { names: string } | null;
}) {
  const t = useStaffTranslations();
  const {
    hasUsualCrew,
    shopSlug,
    canConfigure,
    openKey,
    onToggle,
    onChoose,
    onCloseMenu,
    registerToggle,
  } = board;
  const sailed = departure.status === "sailed";
  const actions = canConfigure && !sailed;
  return (
    // **The row is the departure's door** — the ledger row's construction (`LedgerRow`,
    // src/components/ui/ledger.tsx): a stretched link, last in the row, named by the title, over a
    // row that hovers and presses as one.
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
        <p
          className={`col-start-1 row-start-1 flex min-h-8 items-center text-base leading-tight font-semibold whitespace-nowrap tabular-nums ${sailed ? "text-muted" : ""}`}
        >
          {time}
        </p>
        <div className="col-span-full row-start-2 min-w-0 md:col-span-1 md:col-start-2 md:row-start-1 md:pt-1">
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
                `${t("schedule.builder.crewLabel")} ${crewLine.names}`
              ) : (
                <>
                  {t("schedule.builder.crewLabel")}{" "}
                  <span className="font-medium text-warning">
                    {t("schedule.builder.crewNobodyYet")}
                  </span>
                </>
              )}
            </p>
          ) : null}
          {departure.crewAway ? (
            <p className="mt-0.5 flex items-start gap-1.5 text-sm font-medium text-warning">
              <DiveDayIcon name="warning" className="mt-0.5 size-3.5 shrink-0" />
              <span>{departure.crewAway}</span>
            </p>
          ) : null}
          {departure.rollCallOpen ? (
            <RollCallFlag
              departure={{ ...departure, rollCallOpen: departure.rollCallOpen }}
              shopSlug={shopSlug}
            />
          ) : departure.conflicts ? (
            <ConflictFlag departure={departure} shopSlug={shopSlug} />
          ) : departure.rehearsal ? (
            <Badge size="sm" className="mt-1">
              {t("trips.rehearsal.label")}
            </Badge>
          ) : departure.unpriced && !sailed ? (
            <PriceFlag departure={departure} shopSlug={shopSlug} />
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
            // The "⋯" overhangs the 32px line by its excess (44 − 2 × 6).
            className="col-start-3 row-start-1 -my-1.5 -me-2 md:col-start-4"
          />
        ) : canConfigure ? (
          // A boat already home has no "⋯", and keeps its column empty so its
          // seats stand in the same column as every other row's.
          <span aria-hidden="true" className="col-start-3 row-start-1 -me-2 w-11 md:col-start-4" />
        ) : null}
      </div>
      <Link
        href={`/shop/${shopSlug}/trips/${departure.tripId}`}
        aria-label={departure.title}
        data-departure-door=""
        className="absolute inset-0 z-0 rounded-[inherit] focus-visible:focus-ring-inset"
      />
    </div>
  );
}
