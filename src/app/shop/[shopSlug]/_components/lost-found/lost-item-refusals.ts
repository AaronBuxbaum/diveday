import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";

const REFUSALS: ReadonlyMap<string, StaffMessageKey> = new Map([
  ["empty", "desk.lostFound.refusals.empty"],
  ["too_long", "desk.lostFound.refusals.tooLong"],
  ["link", "desk.lostFound.refusals.link"],
  ["not_found", "desk.lostFound.refusals.notFound"],
  ["seat_not_on_trip", "desk.lostFound.refusals.seatNotOnTrip"],
  ["not_open", "desk.lostFound.refusals.notOpen"],
  ["no_owner", "desk.lostFound.refusals.noOwner"],
  ["already_told", "desk.lostFound.refusals.alreadyTold"],
  ["no_contact", "desk.lostFound.refusals.noContact"],
  ["failed", "desk.lostFound.refusals.failed"],
]);

export function lostItemRefusalText(t: StaffTranslator, reason: string): string {
  return t(REFUSALS.get(reason) ?? "desk.lostFound.refusals.other");
}
