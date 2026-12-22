import Link from "next/link";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { tapTargetLinkClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { WeekDeparture } from "./WeekBoard";

/**
 * What a departure on the board is standing in that a person has to sort out: divers the desk saw
 * at the dock whose seat has not come back, and people on two overlapping departures.
 */
export type WeekConflictCounts = { dock: number; clashes: number };

/**
 * **The loudest thing this board can say** (DOM-H3): the boat is back and somebody on its list was
 * never counted.
 */
export function RollCallFlag({
  departure,
  shopSlug,
}: {
  departure: WeekDeparture & { rollCallOpen: { diveNumber: number; uncounted: number } };
  shopSlug: string;
}) {
  const t = useStaffTranslations();
  return (
    <Link
      href={`/shop/${shopSlug}/trips/${departure.tripId}/manifest?checkpoint=after_dive_${departure.rollCallOpen.diveNumber}`}
      aria-label={t("schedule.builder.rollCallOpenAria", {
        ref: departure.ref,
        dive: departure.rollCallOpen.diveNumber,
      })}
      className={`${FLAG_CLASS} text-danger`}
    >
      <DiveDayIcon name="warning" className="size-3.5" />
      {t("schedule.builder.rollCallOpen", { count: departure.rollCallOpen.uncounted })}
    </Link>
  );
}

/**
 * **A departure with something for a person to sort out**: a diver at the dock with no seat
 * outranks a person booked twice, because the first is somebody standing there now.
 */
export function ConflictFlag({
  departure,
  shopSlug,
}: {
  departure: WeekDeparture & { conflicts?: WeekConflictCounts | null };
  shopSlug: string;
}) {
  const t = useStaffTranslations();
  const conflicts = departure.conflicts;
  if (!conflicts) return null;
  const dock = conflicts.dock > 0;
  const count = dock ? conflicts.dock : conflicts.clashes;
  return (
    <Link
      href={`/shop/${shopSlug}/trips/${departure.tripId}#${dock ? "dock" : "clashes"}`}
      aria-label={t(
        dock ? "schedule.builder.dockWaitingAria" : "schedule.builder.bookedTwiceAria",
        {
          ref: departure.ref,
          count,
        },
      )}
      className={`${FLAG_CLASS} text-warning-strong`}
    >
      <DiveDayIcon name="warning" className="size-3.5" />
      {t(dock ? "schedule.builder.dockWaiting" : "schedule.builder.bookedTwice", { count })}
    </Link>
  );
}

/** **A flag is its own target, over the row's door**. */
export const FLAG_CLASS = `${tapTargetLinkClass} relative z-10 gap-1.5 text-xs font-semibold hover:underline`;
