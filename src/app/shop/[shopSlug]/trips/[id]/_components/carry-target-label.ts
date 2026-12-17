import type { StaffTranslator } from "@/i18n/staff-messages";
import type { SeatMove } from "./roster-model";

/**
 * One "Carry the wait list" option: the departure as the move names it, and the seats it still
 * sells.
 */
export function carryTargetLabel(target: SeatMove["targets"][number], t: StaffTranslator): string {
  return t("trips.guests.carryWaitlistTarget", {
    target: `${target.dayLabel} · ${target.timeLabel} · ${target.label}`,
    count: target.seatsLeft,
  });
}
