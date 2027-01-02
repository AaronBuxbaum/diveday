import { attachDateInterestsToDeparture } from "@/db/bookings/interests";
import type { AppDb, AppTransaction } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import {
  createTripOrRefusal,
  createTripSeriesOrRefusal,
  duplicateTripOrRefusal,
  getTripCrewAssignments,
  isSeriesBoatOutOfService,
  type NewTrip,
  type NewTripSeries,
  setTripCrew,
  type TripCrewMemberInput,
} from "@/db/trips/trips";
import { type CarryInterestsOutcome, carryInterests } from "@/features/bookings/interest-roll";
import { discardFormDraft } from "@/features/platform/form-drafts";
import { log } from "@/lib/platform/log";
import type { CalendarDate } from "@/lib/time/calendar-date";

type Author = { shopId: string; actorPersonId: string };

/** Who the new departure is for: requests answered by it, and a full boat whose wait list it takes. */
type AskedFor = { interestIds: string[]; carryFromTripId?: string };

export type PlannedDeparture = { trip: NewTrip; crew: readonly TripCrewMemberInput[] };

type Added = {
  ok: true;
  /** The departure, or a run's first date. */
  tripId: string;
  count: number;
  crewIncomplete: boolean;
  carried: CarryInterestsOutcome | null;
};

export type AddOutcome = Added | { ok: false; inTheYardOn: CalendarDate | null };

type Wanted = { tripId: string; crew: readonly TripCrewMemberInput[] };

/**
 * Crew go on once the departure is saved, one departure at a time: each takes the shop's one crew lock, and a run
 * holding it for a season of dates would keep every other crew change waiting. A crew that can't go on leaves the
 * departure up without them, and says so rather than ask for the departure again. True when everyone is on.
 */
async function putCrewOn(db: AppDb, author: Author, wanted: Wanted[]): Promise<boolean> {
  let everyoneOn = true;
  for (const { tripId, crew } of wanted) {
    if (crew.length === 0) continue;
    const options = { actorPersonId: author.actorPersonId, requireScheduledShift: true };
    const on = await setTripCrew(db, author.shopId, tripId, crew, options).catch(
      (error: unknown) => {
        const errorCode = error instanceof Error ? error.name : "unknown_error";
        log("departure.crew_not_added", "error", { shopId: author.shopId, tripId, errorCode });
        return false;
      },
    );
    everyoneOn &&= on;
  }
  return everyoneOn;
}

async function answerAsks(
  tx: AppTransaction,
  { shopId, actorPersonId }: Author,
  tripId: string,
  { interestIds, carryFromTripId }: AskedFor,
): Promise<CarryInterestsOutcome | null> {
  await attachDateInterestsToDeparture(tx, {
    shopId,
    tripId,
    interestIds,
    createdByPersonId: actorPersonId,
  });
  await discardFormDraft(tx, shopId, actorPersonId, "add_departure");
  return carryFromTripId
    ? carryInterests(tx, { shopId, fromTripId: carryFromTripId, toTripId: tripId })
    : null;
}

/** One departure, and the day's usual second one when asked; a second the yard or the form refuses is left off. */
export async function addDeparture(
  db: AppDb,
  author: Author,
  input: { departure: PlannedDeparture; also: PlannedDeparture | null; asked: AskedFor },
): Promise<AddOutcome> {
  const saved = await db.transaction(async (tx) => {
    const add = async ({ trip, crew }: PlannedDeparture) => {
      const created = await createTripOrRefusal(tx, trip);
      if (!created || "refusal" in created) {
        return { ok: false as const, inTheYardOn: created?.firstDay ?? null };
      }
      const write = { code: "departure_added" as const, tripId: created.id };
      await recordShopActivity(tx, { ...author, write });
      return { ok: true as const, tripId: created.id, crew };
    };
    const first = await add(input.departure);
    if (!first.ok) return first;
    const second = input.also ? await add(input.also) : null;
    const carried = await answerAsks(tx, author, first.tripId, input.asked);
    return {
      ok: true as const,
      tripId: first.tripId,
      added: second?.ok ? [first, second] : [first],
      carried,
    };
  });
  if (!saved.ok) return saved;
  const { added, carried, tripId } = saved;
  const crewIncomplete = !(await putCrewOn(db, author, added));
  return { ok: true, tripId, count: added.length, crewIncomplete, carried };
}

/** A repeating departure: every date, its crew, and one line on the first. */
export async function addRun(
  db: AppDb,
  author: Author,
  input: { run: NewTripSeries; crew: readonly TripCrewMemberInput[]; asked: AskedFor },
): Promise<AddOutcome> {
  const saved = await db.transaction(async (tx) => {
    const series = await createTripSeriesOrRefusal(tx, input.run);
    if (isSeriesBoatOutOfService(series)) {
      return { ok: false as const, inTheYardOn: series.firstDay };
    }
    const [first] = series?.trips ?? [];
    if (!series || !first) return { ok: false as const, inTheYardOn: null };
    const write = { code: "series_added" as const, tripId: first.id };
    await recordShopActivity(tx, { ...author, write });
    const carried = await answerAsks(tx, author, first.id, input.asked);
    return { ok: true as const, tripId: first.id, dates: series.trips, carried };
  });
  if (!saved.ok) return saved;
  const { tripId, dates, carried } = saved;
  const wanted = dates.map((date) => ({ tripId: date.id, crew: input.crew }));
  const crewIncomplete = !(await putCrewOn(db, author, wanted));
  return { ok: true, tripId, count: dates.length, crewIncomplete, carried };
}

/** "Copy", with the source's crew, roles and all, when "Same crew" is ticked. */
export async function copyDeparture(
  db: AppDb,
  author: Author,
  input: { tripId: string; startsAt: Date; sameCrew: boolean },
): Promise<{ ok: true; crewCame: boolean } | { ok: false; inTheYard: boolean }> {
  const { shopId } = author;
  const saved = await db.transaction(async (tx) => {
    const copy = await duplicateTripOrRefusal(tx, shopId, input.tripId, input.startsAt);
    if (!copy || copy === "boat_out_of_service") return { ok: false as const, inTheYard: !!copy };
    const crew = input.sameCrew ? await getTripCrewAssignments(tx, shopId, input.tripId) : [];
    const write = { code: "departure_copied" as const, tripId: copy.id };
    await recordShopActivity(tx, { ...author, write });
    return { ok: true as const, tripId: copy.id, crew };
  });
  if (!saved.ok) return saved;
  return { ok: true, crewCame: await putCrewOn(db, author, [saved]) };
}
