import { urgencyFor } from "@/features/day/today-urgency";
import { emergencyCardBlankText, lostItemsWaitingText } from "@/i18n/today-labels";
import {
  staffDestination,
  staffDestinationHref,
  staffShopRoot,
} from "@/lib/platform/staff-destinations";
import { shopPath } from "@/lib/platform/staff-notices";
import { HOUR_MS } from "@/lib/time/clock";
import { formatRelativeDay } from "@/lib/time/format";
import { hasSailed } from "@/lib/trips/trips";
import { departureClockOrder } from "./day-spine";
import type { TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";
import { at } from "./today-shared";

/** The offline manifest priming window (ADR 20260726-shopwide-offline-manifest-priming), so the carried copy can still be fixed. */
const EMERGENCY_CARD_WINDOW_MS = 48 * HOUR_MS;

export type DeskFacts = { emergencyCardHasNumbers: boolean; lostItemsWaiting: number };

/**
 * The desk's two quiet facts:
 * - A blank emergency reference while a departure sails within 48 hours: one desk row, naming the first boat that would carry it, ranked by that boat's urgency.
 * - Found items waiting: one counting row, also Lost and found's door.
 */
export function pushDeskRows(actions: TodayAction[], ctx: TodayRowsContext, facts: DeskFacts) {
  const { inWindow, now, timeZone, locale, t, shopSlug } = ctx;
  if (!facts.emergencyCardHasNumbers) {
    // A boat at sea comes first: the desk can still radio her a number. The row lets go when she is home.
    const out = [
      ...ctx.wave.boatsOut.out,
      ...inWindow.filter((trip) => hasSailed(trip.startsAt, now)),
    ].sort(departureClockOrder((trip) => trip.id))[0];
    const next = inWindow
      .filter(
        (trip) =>
          !hasSailed(trip.startsAt, now) &&
          trip.startsAt.getTime() - now.getTime() <= EMERGENCY_CARD_WINDOW_MS,
      )
      .sort(
        departureClockOrder(
          (trip) => trip.id,
          (trip) => (trip.boatId ? ctx.wave.boatNames.get(trip.boatId) : null),
        ),
      )[0];
    const boat = out ?? next;
    if (boat) {
      const words = emergencyCardBlankText(t, {
        time: at(boat.startsAt, timeZone, locale),
        day: formatRelativeDay(boat.startsAt, now, locale, timeZone),
        out: boat === out,
      });
      actions.push({
        id: "emergency-card-blank",
        kind: "emergency_card_blank",
        urgency: urgencyFor(boat.startsAt, now),
        subject: words.subject,
        context: null,
        // A desk row, not a boat's: filed on the boat it hid inside a folded Tomorrow. It still ranks by that boat's urgency.
        detail: words.detail,
        actionLabel: words.actionLabel,
        href: shopPath(shopSlug, "settings", "emergency-reference"),
        dueAt: boat.startsAt,
      });
    }
  }
  if (facts.lostItemsWaiting > 0) {
    const words = lostItemsWaitingText(t, facts.lostItemsWaiting);
    actions.push({
      id: "lost-items-waiting",
      kind: "lost_items_waiting",
      urgency: "later",
      subject: words.subject,
      context: null,
      detail: "",
      actionLabel: words.actionLabel,
      href: staffDestinationHref(staffShopRoot(shopSlug), staffDestination("lostFound")),
      dueAt: null,
    });
  }
}
