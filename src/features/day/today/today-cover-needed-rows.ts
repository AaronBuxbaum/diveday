import { urgencyFor } from "@/features/day/today-urgency";
import { coverNeededDetailText, openCrewActionText } from "@/i18n/today-labels";
import { WEEK_PARAM, weekStartOf } from "@/lib/crew-and-boats/week-board";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import type { TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";
import { at } from "./today-shared";

export function pushCoverNeededRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { inWindow, shopSlug, timeZone, locale, t, now } = ctx;
  for (const trip of inWindow) {
    const cover = ctx.wave.courseCrewCounts.get(trip.id)?.cover ?? [];
    if (cover.length === 0) continue;
    const when = at(trip.startsAt, timeZone, locale);
    const day = calendarDateInTimezone(trip.startsAt, timeZone);
    actions.push({
      id: `cover-needed:${trip.id}`,
      kind: "cover_needed",
      urgency: urgencyFor(trip.startsAt, now),
      subject: trip.title,
      context: when,
      departure: { tripId: trip.id, label: `${trip.title} · ${when}` },
      aboutDeparture: true,
      detail: coverNeededDetailText(
        t,
        cover.map((person) => person.fullName),
      ),
      actionLabel: openCrewActionText(t),
      href: `${shopPath(shopSlug, "staffing")}?${WEEK_PARAM}=${weekStartOf(day)}&day=${day}`,
      dueAt: trip.startsAt,
    });
  }
}
