import { urgencyFor } from "@/features/day/today-urgency";
import { boatSnagDetailText, openBoatCheckActionText } from "@/i18n/today-gear-labels";
import { shopPath } from "@/lib/platform/staff-notices";
import type { TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";

/** One `boat_snag` row per open snag. The door is the boat's next departure's check, else the departure it was written on, else the fleet row. Urgency follows that next departure. Informs, never gates. */
export function pushBoatSnagRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { boatSnags } = ctx.wave;
  const { shopSlug, t, now } = ctx;
  for (const snag of boatSnags) {
    const tripId = snag.next?.tripId ?? (snag.notedOnLive ? snag.notedOnTripId : null);
    const dueAt = snag.next?.startsAt ?? null;
    actions.push({
      id: `boat-snag:${snag.id}`,
      kind: "boat_snag",
      urgency: urgencyFor(dueAt, now),
      subject: snag.boatName,
      context: null,
      detail: boatSnagDetailText(t, snag),
      actionLabel: openBoatCheckActionText(t),
      href: tripId
        ? `/shop/${shopSlug}/trips/${tripId}/manifest`
        : `${shopPath(shopSlug, "boats")}#boat-${snag.boatId}`,
      dueAt,
    });
  }
}
