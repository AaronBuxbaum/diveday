import { urgencyFor } from "@/features/day/today-urgency";
import { crewAwayDetailText, openCrewActionText } from "@/i18n/today-labels";
import type { TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";
import { at } from "./today-shared";

/**
 * One `crew_away` row per departure ahead whose rostered crew said they are away. Informs, never gates (ADR 20260902-crew-requests-and-blackouts).
 * Only departures still to sail: once a boat has left, who is aboard is the roll call's question.
 */
export function pushCrewAwayRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { crewAway } = ctx.wave;
  const { inWindow, shopSlug, timeZone, locale, t, now } = ctx;
  for (const trip of inWindow) {
    // A crew member a staffer said is working it anyway raises nothing.
    const away = (crewAway.get(trip.id) ?? []).filter((person) => !person.acknowledged);
    if (away.length === 0) continue;
    const when = at(trip.startsAt, timeZone, locale);
    actions.push({
      id: `crew-away:${trip.id}`,
      kind: "crew_away",
      urgency: urgencyFor(trip.startsAt, now),
      subject: trip.title,
      context: when,
      departure: { tripId: trip.id, label: `${trip.title} · ${when}` },
      aboutDeparture: true,
      detail: crewAwayDetailText(t, locale, away),
      actionLabel: openCrewActionText(t),
      href: `/shop/${shopSlug}/trips/${trip.id}?view=edit#crew`,
      ...(away.length === 1 && away[0] ? { staffPersonId: away[0].personId } : {}),
      crewAway: {
        people: away.map((person) => ({ personId: person.personId, fullName: person.fullName })),
      },
      dueAt: trip.startsAt,
    });
  }
}
