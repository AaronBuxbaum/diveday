import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { attachDateInterestsToDeparture } from "@/db/bookings/interests";
import type { AppDb, AppTransaction } from "@/db/client";
import { flushUrgentCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { recordShopActivityWithin } from "@/db/day/shop-activity";
import {
  createTripOrRefusal,
  createTripSeriesOrRefusal,
  duplicateTripOrRefusal,
  getTripCrewAssignments,
  isSeriesBoatOutOfService,
  type NewTrip,
  type NewTripSeries,
  rewriteTripCrew,
  type TripCrewMemberInput,
} from "@/db/trips/trips";
import { type CarryInterestsOutcome, carryInterests } from "@/features/bookings/interest-roll";
import { discardFormDraft } from "@/features/platform/form-drafts";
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

/**
 * The departure, its crew and everything about it are saved together or not at all. The crew go on last, since that
 * takes the shop's one crew lock, and hear of it only once it is saved. A crew the shop's rules refuse leaves the
 * departure up without them.
 */
async function saveWhole<T>(
  db: AppDb,
  { shopId, actorPersonId }: Author,
  save: (
    tx: AppTransaction,
    crewFor: (tripId: string, crew: readonly TripCrewMemberInput[]) => void,
  ) => Promise<T>,
): Promise<{ saved: T; crewIncomplete: boolean }> {
  const outcome = await db.transaction(async (tx) => {
    const wanted: { tripId: string; crew: readonly TripCrewMemberInput[] }[] = [];
    const saved = await save(tx, (tripId, crew) => {
      if (crew.length > 0) wanted.push({ tripId, crew });
    });
    const crewed: string[] = [];
    const options = { actorPersonId, requireScheduledShift: true };
    for (const { tripId, crew } of wanted) {
      if (await rewriteTripCrew(tx, shopId, tripId, crew, options)) crewed.push(tripId);
    }
    return { saved, wanted, crewed };
  });
  for (const tripId of outcome.crewed) await publishManifestEvent(db, shopId, tripId);
  await flushUrgentCrewNotices(db, { shopId, tripIds: outcome.crewed });
  return {
    saved: outcome.saved,
    crewIncomplete: outcome.crewed.length < outcome.wanted.length,
  };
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
  const { saved, crewIncomplete } = await saveWhole(db, author, async (tx, crewFor) => {
    const add = async ({ trip, crew }: PlannedDeparture) => {
      const created = await createTripOrRefusal(tx, trip);
      if (!created || "refusal" in created) {
        return { ok: false as const, inTheYardOn: created?.firstDay ?? null };
      }
      const write = { code: "departure_added" as const, tripId: created.id };
      await recordShopActivityWithin(tx, { ...author, write });
      crewFor(created.id, crew);
      return { ok: true as const, tripId: created.id };
    };
    const first = await add(input.departure);
    if (!first.ok) return first;
    const second = input.also ? await add(input.also) : null;
    const carried = await answerAsks(tx, author, first.tripId, input.asked);
    return { ...first, count: second?.ok ? 2 : 1, carried };
  });
  return saved.ok ? { ...saved, crewIncomplete } : saved;
}

/** A repeating departure: every date, its crew, and one line on the first. */
export async function addRun(
  db: AppDb,
  author: Author,
  input: { run: NewTripSeries; crew: readonly TripCrewMemberInput[]; asked: AskedFor },
): Promise<AddOutcome> {
  const { saved, crewIncomplete } = await saveWhole(db, author, async (tx, crewFor) => {
    const series = await createTripSeriesOrRefusal(tx, input.run);
    if (isSeriesBoatOutOfService(series)) {
      return { ok: false as const, inTheYardOn: series.firstDay };
    }
    const [first] = series?.trips ?? [];
    if (!series || !first) return { ok: false as const, inTheYardOn: null };
    for (const date of series.trips) crewFor(date.id, input.crew);
    const write = { code: "series_added" as const, tripId: first.id };
    await recordShopActivityWithin(tx, { ...author, write });
    const carried = await answerAsks(tx, author, first.id, input.asked);
    return { ok: true as const, tripId: first.id, count: series.trips.length, carried };
  });
  return saved.ok ? { ...saved, crewIncomplete } : saved;
}

/** "Copy", with the source's crew, roles and all, when "Same crew" is ticked. */
export async function copyDeparture(
  db: AppDb,
  author: Author,
  input: { tripId: string; startsAt: Date; sameCrew: boolean },
): Promise<{ ok: true; crewCame: boolean } | { ok: false; inTheYard: boolean }> {
  const { shopId } = author;
  const { saved, crewIncomplete } = await saveWhole(db, author, async (tx, crewFor) => {
    const copy = await duplicateTripOrRefusal(tx, shopId, input.tripId, input.startsAt);
    if (!copy || copy === "boat_out_of_service") return { ok: false as const, inTheYard: !!copy };
    if (input.sameCrew) crewFor(copy.id, await getTripCrewAssignments(tx, shopId, input.tripId));
    const write = { code: "departure_copied" as const, tripId: copy.id };
    await recordShopActivityWithin(tx, { ...author, write });
    return { ok: true as const };
  });
  return saved.ok ? { ok: true, crewCame: !crewIncomplete } : saved;
}
