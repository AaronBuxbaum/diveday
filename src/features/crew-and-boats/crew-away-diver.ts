import type { AppDb } from "@/db/client";
import { type PublicCrewMember, publicCrewByTrip } from "@/db/trips/trips";
import { crewAwayByTrip } from "@/features/crew-and-boats/crew-away";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";

type DepartureWindow = { id: string; startsAt: Date; endsAt: Date };
type DiverCrewMember = PublicCrewMember & { away: boolean };

/**
 * **The crew a diver is told about, each marked when they are away** (the diver's half):
 * `tripPublicCrew`, with `away` true for
 * a member `crewAwayByTrip` names on this departure, the one place the rule
 * lives. Only the mark leaves this function, never the note or
 * the dates: why a person is away is their own business. Informs, never gates.
 */
export async function diverCrewWithAway(
  db: AppDb,
  shopId: string,
  trip: DepartureWindow,
  timeZone: string,
): Promise<DiverCrewMember[]> {
  return (await diverCrewsWithAway(db, shopId, [trip], timeZone)).get(trip.id) ?? [];
}

export async function diverCrewsWithAway(
  db: AppDb,
  shopId: string,
  departures: readonly DepartureWindow[],
  timeZone: string,
): Promise<Map<string, DiverCrewMember[]>> {
  if (departures.length === 0) return new Map();
  const tripIds = departures.map((trip) => trip.id);
  // One round trip: the caller already holds each departure's window, and a
  // schedule day never falls outside it, so the days away are read for that
  // window beside the crew rather than after them (the diver pages' phase
  // budgets, `staff-render-cost.test.ts`).
  const [crews, awayByTrip] = await Promise.all([
    publicCrewByTrip(db, shopId, tripIds),
    crewAwayByTrip(db, shopId, tripIds, timeZone, {
      from: calendarDateInTimezone(
        new Date(Math.min(...departures.map((trip) => trip.startsAt.getTime()))),
        timeZone,
      ),
      to: calendarDateInTimezone(
        new Date(Math.max(...departures.map((trip) => trip.endsAt.getTime()))),
        timeZone,
      ),
    }),
  ]);
  return new Map(
    [...crews].map(([tripId, crew]) => {
      // A crew member a staffer said is working it anyway is not marked.
      const away = new Set(
        (awayByTrip.get(tripId) ?? [])
          .filter((entry) => !entry.acknowledged)
          .map((entry) => entry.personId),
      );
      return [tripId, crew.map((member) => ({ ...member, away: away.has(member.personId) }))];
    }),
  );
}
