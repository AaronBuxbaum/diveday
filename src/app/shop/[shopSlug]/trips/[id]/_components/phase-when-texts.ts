import type { StaffTranslator } from "@/i18n/staff-messages";
import { recordFrom } from "@/lib/platform/typed-record";
import { formatTime, formatWeekday } from "@/lib/time/format";
import { CLOCK_PHASES, type ClockPhase, type PhaseWhen } from "@/lib/trips/trip-clock";

/** The line under each phase of the strip: its day, its hour, or how far it has come. */
export function phaseWhenTexts(
  t: StaffTranslator,
  whens: Record<ClockPhase, PhaseWhen | null>,
  { locale, timeZone }: { locale: string; timeZone: string },
): Record<ClockPhase, string | null> {
  const whenText = (when: PhaseWhen | null): string | null => {
    if (!when) return null;
    switch (when.kind) {
      case "seats":
        return t("trips.clock.when.seats", { booked: when.booked, capacity: when.capacity });
      case "here":
        return t("trips.clock.when.here", { count: when.count });
      case "done":
        return t("trips.clock.when.done");
      case "now":
        return t("trips.clock.when.now");
      case "day":
        return formatWeekday(when.at, locale, timeZone);
      case "time":
        return formatTime(when.at, locale, timeZone);
    }
  };
  return recordFrom(CLOCK_PHASES, (phase) => whenText(whens[phase]));
}
