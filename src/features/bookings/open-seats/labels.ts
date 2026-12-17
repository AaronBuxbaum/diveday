import type { StaffTranslator } from "@/i18n/staff-messages";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { OpenSeatsDebrief } from "./rules";

/** The open-seats debrief as one sentence. `cachedListFormat`: the Details tab formats on every sailed departure (Biome's `intlCache`). Null when there is no clause. */
export function openSeatsDebriefText(
  t: StaffTranslator,
  locale: string,
  debrief: OpenSeatsDebrief,
  input: { comparableDate: string },
): string | null {
  const clauses: string[] = [];
  if (debrief.lastBookingDaysOut !== null) {
    clauses.push(t("trips.openSeats.lastBooking", { days: debrief.lastBookingDaysOut }));
  }
  // Only the absent deal is a clause.
  if (!debrief.dealSent) clauses.push(t("trips.openSeats.noDeal"));
  if (debrief.comparable) {
    clauses.push(
      t(
        debrief.comparable.samePrice
          ? "trips.openSeats.comparableSamePrice"
          : "trips.openSeats.comparableOtherPrice",
        { title: debrief.comparable.title, date: input.comparableDate },
      ),
    );
  }
  if (clauses.length === 0) return null;
  return t("trips.openSeats.sentence", {
    seats: debrief.openSeats,
    facts: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(clauses),
  });
}
