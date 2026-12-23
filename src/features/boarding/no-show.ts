import { and, eq, isNull, sql } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import {
  observationStanding,
  type RecordObservationOutcome,
  recordBoardingObservation,
  settleBoardingObservations,
} from "@/db/boarding/boarding-observations";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { onTheWaterByRollCall } from "@/db/boarding/manifests";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { spendOpenSightingsOfSeat } from "@/db/boarding/open-sightings";
import { departureOpenToDiver } from "@/db/bookings/interest-offers";
import { listDepartureInterests } from "@/db/bookings/interests";
import { lockSeat } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { expirePendingCheckoutsForBooking } from "@/db/money/checkouts";
import { recordActivityRow } from "@/db/platform/operations";
import {
  bookings,
  includingRemoved,
  people,
  peopleWithRemoved,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import { tripPrimarySiteId } from "@/db/trips/trip-primary-site";
import { pagedUpcomingTripsWithCounts, seatHeld } from "@/db/trips/trips";

import { isStaff } from "@/lib/accounts/authz";
import type { BoardingObservationConflict } from "@/lib/boarding/boarding-observations";
import {
  type NoShowGate,
  noShowGate,
  type SalvageOffer,
  salvageOffer,
} from "@/lib/boarding/no-show";
import { seatName } from "@/lib/bookings/held-seat";
import { type SimilarDeparture, similarDepartures } from "@/lib/bookings/similar-departures";
import { nowDate } from "@/lib/time/clock";

/**
 * The writer of `bookings.status = "no_show"`. The staffer's confirm tap is the seat release
 * (ADR 20260911-the-confirm-tap-is-the-release). It touches no money: what a missed diver owes or
 * is owed is a person's decision, on the order.
 */

/** Every gate code but `eligible`, plus a booking this shop cannot see and a recorder who is not its staff. */
export type MarkNoShowOutcome =
  | { ok: true; bookingId: string; tripId: string; personName: string }
  | { ok: false; reason: Exclude<NoShowGate, "eligible"> | "not_found" | "staff_not_found" };

export type UndoNoShowOutcome =
  | {
      ok: true;
      bookingId: string;
      tripId: string;
      /** `dismissed`: already recorded and since set aside; a resend seats nobody. */
      state: "applied" | "pending" | "dismissed";
    }
  | {
      ok: true;
      bookingId: string;
      tripId: string;
      state: "conflict";
      conflict: BoardingObservationConflict;
    }
  | Extract<RecordObservationOutcome, { ok: false }>;

/** `loadActiveStaffRoles` has already proven the person is this shop's and active. */
export async function activeStaffRecorderId(
  tx: DbExecutor,
  shopId: string,
  personId: string,
): Promise<{ id: string; name: string } | null> {
  const roles = await loadActiveStaffRoles(tx, shopId, personId);
  if (!roles || !isStaff(roles)) return null;
  const [row] = await tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.shopId, shopId)))
    .limit(1);
  return row ? { id: personId, name: row.name } : null;
}

/**
 * Record that a diver never turned up, and free their seat. The gate runs again here under `FOR UPDATE`:
 * a door drawn seconds ago is not evidence. Writes nothing to the arrival trail: a sighting stands, which
 * is why undo reads the diver as checked in again. The mark, being newer, outranks the sighting as a dive
 * day (`peopleWhoDivedBefore`).
 */
export async function markBookingNoShow(
  db: AppDb,
  input: { shopId: string; bookingId: string; recordedByPersonId: string; now?: Date },
): Promise<MarkNoShowOutcome> {
  const now = input.now ?? nowDate();
  const result = await db.transaction(async (tx): Promise<MarkNoShowOutcome> => {
    const recorder = await activeStaffRecorderId(tx, input.shopId, input.recordedByPersonId);
    if (!recorder) return { ok: false, reason: "staff_not_found" };

    const locked = await lockSeat(tx, input);
    if (!locked) return { ok: false, reason: "not_found" };
    const tripId = locked.departureId;
    const [seat] = await locked.seatRows(
      tx
        .select({
          id: bookings.id,
          status: bookings.status,
          tripId: tripsWithDeleted.id,
          tripStatus: tripsWithDeleted.status,
          startsAt: tripsWithDeleted.startsAt,
          fullName: peopleWithRemoved.fullName,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
          identityBookedAs: bookings.identityBookedAs,
        })
        .from(bookings)
        .innerJoin(
          tripsWithDeleted,
          and(eq(tripsWithDeleted.id, bookings.tripId), isNull(tripsWithDeleted.deletedAt)),
        )
        .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, tripId),
          ),
        )
        .limit(1),
      [bookings, peopleWithRemoved],
    );
    // Not found, never "not yours": a staff surface must not learn the row exists.
    if (!seat) return { ok: false, reason: "not_found" };
    // On a held seat, the name it was booked under.
    const personName = seatName(seat.fullName, seat);

    const gate = noShowGate({
      bookingStatus: seat.status,
      // Correct without its own lock only because the rail takes the booking row `FOR UPDATE` too
      // (`recordRollCall`); `roll-call.postgres.test.ts` races them. Any checkpoint and both statements that
      // place the diver at sea count; the dock's own `not_boarded` means "never left" and stays eligible.
      onTheWater: await onTheWaterByRollCall(tx, {
        shopId: input.shopId,
        tripId: seat.tripId,
        bookingId: seat.id,
      }),
      tripStatus: seat.tripStatus,
      startsAt: seat.startsAt,
      now,
    });
    if (gate !== "eligible") return { ok: false, reason: gate };

    const [updated] = await tx
      .update(bookings)
      .set({
        status: "no_show",
        offlineAssignmentGeneration: sql`${nextOfflineGeneration(bookings.offlineAssignmentGeneration)}`,
      })
      .where(and(eq(bookings.id, seat.id), seatHeld))
      .returning({ id: bookings.id });
    if (!updated) return { ok: false, reason: "already_marked" };
    await spendOpenSightingsOfSeat(tx, input.shopId, seat.id, now);
    // The released seat is not the diver's to pay for any more.
    await expirePendingCheckoutsForBooking(tx, input.shopId, seat.id);

    await recordActivityRow(tx, {
      shopId: input.shopId,
      tripId: seat.tripId,
      bookingId: seat.id,
      actorPersonId: recorder.id,
      code: "booking_no_show",
      params: { actor: recorder.name, diver: personName },
      occurredAt: now,
    });
    return { ok: true, bookingId: seat.id, tripId: seat.tripId, personName };
  });
  if (result.ok) await publishManifestEvent(db, input.shopId, result.tripId);
  return result;
}

/**
 * "They're here": take the mark back. The tap is an observation first (`recordBoardingObservation`),
 * committed without waiting on the departure and holding the freed seat in every count; the seat is then
 * allocated under the departure's lock (`settleBoardingObservations`): `applied`, `conflict` with its
 * reason, or `pending` for a busy departure.
 */
export async function undoBookingNoShow(
  db: AppDb,
  input: {
    shopId: string;
    tripId?: string;
    bookingId: string;
    recordedByPersonId: string;
    clientKey?: string;
    now?: Date;
  },
): Promise<UndoNoShowOutcome> {
  const recorded = await recordBoardingObservation(db, input);
  if (!recorded.ok) return recorded;
  const settled = await settleBoardingObservations(db, {
    shopId: input.shopId,
    tripId: recorded.tripId,
    wait: "brief",
    now: input.now,
  });
  const base = { ok: true as const, bookingId: recorded.bookingId, tripId: recorded.tripId };
  if (!settled.ok) return { ...base, state: "pending" };
  const mine = settled.settled.find((row) => row.observationId === recorded.observationId);
  // Another pass holds the row (`SKIP LOCKED`) or settled it: read where it stands.
  if (!mine) {
    const standing = await observationStanding(db, input.shopId, recorded.observationId);
    if (standing?.state === "conflict" && standing.conflict) {
      return { ...base, state: "conflict", conflict: standing.conflict };
    }
    if (standing?.state === "dismissed") return { ...base, state: "dismissed" };
    return { ...base, state: standing?.state === "applied" ? "applied" : "pending" };
  }
  if (mine.state === "conflict" && mine.conflict) {
    return { ...base, state: "conflict", conflict: mine.conflict };
  }
  return { ...base, state: "applied" };
}

/** `automatic` never boards a boat that has left; `desk` is a staffer's Try again. */
export async function settleDockObservations(
  db: AppDb,
  input: { shopId: string; tripId: string; by: "desk" | "automatic" },
): Promise<void> {
  await settleBoardingObservations(db, { ...input, wait: "bounded" });
}

/**
 * What the shop can do once the seat comes free; precedence lives in `salvageOffer`. Already-invited
 * wait-list entries are filtered out so two staff never chase the same diver.
 */
export async function noShowSalvage(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    personIds: string[];
    now?: Date;
  },
): Promise<Map<string, SalvageOffer>> {
  const now = input.now ?? nowDate();
  const offers = new Map<string, SalvageOffer>();
  const personIds = [...new Set(input.personIds)];
  if (personIds.length === 0) return offers;
  const offerEach = (offer: SalvageOffer) => {
    for (const personId of personIds) offers.set(personId, offer);
    return offers;
  };

  // One read for every no-show. A wait list switched off counts nobody: its offer could not be sent.
  const [waitlist, [trip]] = await Promise.all([
    shopHasFeatureOn(db, input.shopId, "waitlist").then((on) =>
      on ? listDepartureInterests(db, input.shopId, input.tripId) : [],
    ),
    db
      .select({ id: trips.id, courseId: trips.courseId, diveSiteId: tripPrimarySiteId(trips) })
      .from(trips)
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
      .limit(1),
  ]);
  const waitlistCount = waitlist.filter(
    ({ interest }) => interest.askedBy === "diver" && !interest.offeredAt,
  ).length;
  if (waitlistCount > 0) return offerEach(salvageOffer({ waitlistCount, alternatives: [] }));
  if (!trip) return offerEach(salvageOffer({ waitlistCount: 0, alternatives: [] }));

  // The storefront's own reader, with `hasSpace`, so an offered day is one the diver could actually take.
  const board = await pagedUpcomingTripsWithCounts(db, input.shopId, {
    now,
    limit: 50,
    hasSpace: true,
    publicOnly: true,
  });
  const similar = similarDepartures({
    full: { tripId: trip.id, courseId: trip.courseId, diveSiteId: trip.diveSiteId },
    candidates: board.trips.map((candidate) => ({
      id: candidate.id,
      title: candidate.title,
      startsAt: candidate.startsAt,
      courseId: candidate.courseId,
      diveSiteId: candidate.diveSite?.id ?? null,
    })),
    limit: board.trips.length,
  });
  // Only days this diver could book from the offer's link (`departureOpenToDiver`), asked `SALVAGE_STEP`
  // at a time in rank order: the same days a one-at-a-time walk would find.
  await Promise.all(
    personIds.map(async (personId) => {
      const alternatives: SimilarDeparture[] = [];
      for (
        let start = 0;
        start < similar.length && alternatives.length < SALVAGE_DAYS;
        start += SALVAGE_STEP
      ) {
        const step = similar.slice(start, start + SALVAGE_STEP);
        const open = await Promise.all(
          step.map((departure) =>
            departureOpenToDiver(db, {
              shopId: input.shopId,
              tripId: departure.tripId,
              personId,
              now,
            }),
          ),
        );
        for (const [index, departure] of step.entries()) {
          if (open[index] && alternatives.length < SALVAGE_DAYS) alternatives.push(departure);
        }
      }
      offers.set(personId, salvageOffer({ waitlistCount: 0, alternatives }));
    }),
  );
  return offers;
}

const SALVAGE_DAYS = 2;

const SALVAGE_STEP = 4;
