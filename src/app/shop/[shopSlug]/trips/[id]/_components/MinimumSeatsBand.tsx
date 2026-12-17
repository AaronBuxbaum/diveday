import { TONE_PANEL_CLASS } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz } from "@/lib/time/format";
import { type MinimumSeatsPolicy, minimumSeatsState } from "@/lib/trips/minimum-seats";

/** Where a departure stands against the head count it needs to run. */
export function MinimumSeatsBand({
  trip,
  booked,
  locale,
  timeZone,
  t,
}: {
  trip: MinimumSeatsPolicy & { startsAt: Date; capacity: number };
  booked: number;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  const state = minimumSeatsState(trip, booked);
  if (state.kind === "none" || state.kind === "met") return null;
  const due = state.kind === "due";
  const deadline = formatDateTimeTz(state.decidesAt, locale, timeZone);
  return (
    // A card in a tone (`TONE_PANEL_CLASS`): at a hand-rolled `p-5` its words
    // started 4px right of the cards around it on a phone.
    <section
      className={`${TONE_PANEL_CLASS} ${
        due ? "border-danger/40 bg-danger/10" : "border-warning/40 bg-warning/10"
      }`}
    >
      <p
        className={`text-xs font-semibold tracking-widest uppercase ${
          due ? "text-danger" : "text-warning-strong"
        }`}
      >
        {t("trips.minimumSeats.eyebrow")}
      </p>
      <h2 className={`mt-1 ${SECTION_TITLE_CLASS} text-balance`}>
        {t("trips.minimumSeats.heading", { shortfall: state.shortfall, minimum: state.minimum })}
      </h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        {due
          ? t("trips.minimumSeats.dueBody", { deadline })
          : t("trips.minimumSeats.shortBody", { deadline })}
      </p>
    </section>
  );
}
