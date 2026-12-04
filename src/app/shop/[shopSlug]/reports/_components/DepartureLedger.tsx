import type { ReactNode } from "react";
import { GroupLabel } from "@/components/ui/group-label";
import { LedgerRow } from "@/components/ui/ledger";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatShortDate } from "@/lib/time/format";

/**
 * **The month's departures as a ledger** — ADR 20260827-the-shops-shelves,
 * decision 3, in the open-ledger grammar of ADR
 * 20260827-clearwater-surface-language (decision 2).
 *
 * Each row is the door to its trip and says three things in words: how full
 * the boat was, how many crew went, and whether any waivers are still out.
 * There are no meters. The seats and waivers bars that stood here drew the
 * same numbers the words already said, and the waiver bar coloured the part
 * that was *missing*, which read as backwards (Aaron, 2026-10-03). A ledger
 * row carries its own nouns, so the phone keeps all three facts.
 *
 * **The ink is on the gap, not the achievement** (issue 775). Seats are quiet
 * at every count: a half-full boat on a month being reviewed is a fact, not a
 * task. Waivers say "all in" quietly, and only the count still to collect
 * takes the warning tone, in words, so colour never carries it alone.
 *
 * From `lg` the title takes the row's left and the facts stand in three fixed
 * columns on its right, so each fact lines up down the month and reads as a
 * column. Below `lg` they wrap under the title.
 */

/** A departure's waivers: none outstanding, or how many still to collect. */
export type DepartureWaivers = {
  /** "All waivers in" or "2 waivers to collect", already worded. */
  fact: string;
  /** True when at least one booked diver has not signed. */
  outstanding: boolean;
};

export type DepartureRow = {
  tripId: string;
  /** The guest list — the row is the door to it. */
  href: string;
  title: string;
  /** Already formatted in the shop's zone and the reader's locale. */
  date: string;
  /** "9 of 12 seats". */
  seats: string;
  /** "3 crew" — never a cost; DiveDay does not know wages (issue #700). */
  crew: string;
  /**
   * What the departure took, net of tax ("$855", fifth loop, item 26): the
   * month figure's own basis, so the rows add up to it. Absent when the page
   * has no money for the row.
   */
  net?: string;
  /** Null for a departure nobody booked: no waivers to collect, so nothing to say. */
  waivers: DepartureWaivers | null;
};

/**
 * The facts' columns from `lg`, each sized for its longest real fact set
 * whole. Spanish is the longest of each: "10 de 12 plazas" (~100px),
 * "3 tripulantes" (~87px with two digits) and "12 exenciones por recoger"
 * (~200px at the critical-text floor). Exported for the Reports skeleton, whose
 * blocks stand in them.
 */
export const SEATS_COLUMN = "lg:w-32";
export const CREW_COLUMN = "lg:w-24";
export const WAIVERS_COLUMN = "lg:w-56";
export const NET_COLUMN = "lg:w-32 lg:text-end";

export function DepartureLedger({
  label,
  labelId,
  count,
  rows,
  pager,
  className = "",
}: {
  label: string;
  /** Names the section for a screen reader through the group label itself. */
  labelId: string;
  /**
   * How many departures the month holds, already worded and pluralised. It
   * belongs to the group header rather than to the pager: the pager renders
   * nothing at all on a single-page month, and a shared fact said once is said
   * where the group owns it.
   */
  count: string;
  rows: DepartureRow[];
  /** The month's `Pager`, rendered by the page that owns the URL grammar. */
  pager?: ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={labelId} className={className || undefined}>
      <GroupLabel as="h2" id={labelId} meta={count}>
        {label}
      </GroupLabel>
      <ul className="mt-2">
        {rows.map((row) => (
          <LedgerRow key={row.tripId} href={row.href} linkLabel={row.title}>
            <div className="flex min-w-0 flex-col gap-2 sm:gap-1 lg:flex-row lg:items-baseline lg:gap-6">
              <p className="min-w-0 text-base font-medium break-words lg:flex-1">
                {row.title}
                <span className="font-normal text-muted tabular-nums">
                  {" · "}
                  {row.date}
                </span>
              </p>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 text-sm whitespace-nowrap text-muted tabular-nums lg:flex-nowrap lg:gap-x-6">
                <span className={`shrink-0 ${SEATS_COLUMN}`}>{row.seats}</span>
                <span className={`shrink-0 ${CREW_COLUMN}`}>{row.crew}</span>
                {row.net !== undefined ? (
                  <span
                    className={`max-w-full shrink-0 text-base font-medium break-words whitespace-normal text-foreground ${NET_COLUMN}`}
                  >
                    {row.net}
                  </span>
                ) : null}
                {row.waivers ? (
                  <span
                    className={`max-w-full shrink-0 text-base break-words whitespace-normal ${WAIVERS_COLUMN} ${
                      row.waivers.outstanding ? "font-medium text-warning-strong" : ""
                    }`.trim()}
                  >
                    {row.waivers.fact}
                  </span>
                ) : (
                  // Holds the column open from `lg` so the rows still line up.
                  <span
                    aria-hidden="true"
                    className={`hidden shrink-0 lg:block ${WAIVERS_COLUMN}`}
                  />
                )}
              </div>
            </div>
          </LedgerRow>
        ))}
      </ul>
      {pager}
    </section>
  );
}

/**
 * The ledger's rows from a page of the month's trips. Every fact carries its
 * own noun: a ledger row has no column header above it to borrow one from,
 * which is also what lets the phone keep all three facts instead of hiding
 * two behind a breakpoint.
 */
export function departureLedgerRows({
  trips,
  crewCounts,
  netByTrip,
  money,
  shopSlug,
  locale,
  timeZone,
  t,
}: {
  trips: readonly {
    tripId: string;
    title: string;
    startsAt: Date;
    capacity: number;
    activeBookings: number;
    waiverComplete: number;
  }[];
  crewCounts: ReadonlyMap<string, number>;
  /** Each departure's net, read off the month's own trips (item 26). */
  netByTrip?: ReadonlyMap<string, number>;
  money?: (cents: number) => string;
  shopSlug: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}): DepartureRow[] {
  return trips.map((trip) => ({
    tripId: trip.tripId,
    href: `/shop/${shopSlug}/trips/${trip.tripId}`,
    title: trip.title,
    date: formatShortDate(trip.startsAt, locale, timeZone),
    seats: t("reports.row.seats", { booked: trip.activeBookings, capacity: trip.capacity }),
    crew: t("reports.row.crew", { count: crewCounts.get(trip.tripId) ?? 0 }),
    ...(netByTrip && money ? { net: money(netByTrip.get(trip.tripId) ?? 0) } : {}),
    // A departure nobody booked has no waivers to collect, so it says nothing
    // about them. Otherwise the row says the one thing a staffer acts on: how
    // many are still out, or that none are.
    waivers:
      trip.activeBookings > 0
        ? trip.waiverComplete >= trip.activeBookings
          ? { fact: t("reports.row.waiversAllIn"), outstanding: false }
          : {
              fact: t("reports.row.waiversToCollect", {
                count: trip.activeBookings - trip.waiverComplete,
              }),
              outstanding: true,
            }
        : null,
  }));
}
