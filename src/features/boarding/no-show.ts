import { and, eq, isNull, sql } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import {
  observationStanding,
  type RecordObservationOutcome,
  recordBoardingObservation,
  settleBoardingObservations,
  spendSightingsOfReleasedSeat,
} from "@/db/boarding/boarding-observations";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { onTheWaterByRollCall } from "@/db/boarding/manifests";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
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
 * **The first writer of `bookings.status = "no_show"`**.
 *
 * The value has existed in the enum since the beginning and a dozen readers
 * branch on it — `ready.ts`, `recap.ts`, `tips.ts`, `closeout.ts` — every one
 * of them dead, because no action in the product ever wrote one. This module is
 * that action's data layer.
 *
 * **The staffer's confirm tap is the seat release.** There is no
 * `seat_released_at` column and no second tap: the mark is the human act, and
 * the seat becoming sellable is its consequence (`src/lib/boarding/no-show.ts` carries
 * the reasoning, and ADR 20260911-the-confirm-tap-is-the-release records it).
 * Which makes the one thing this module must not do worth stating in a docblock
 * and then proving in a test rather than trusting a comment:
 *
 * **It touches no money.** Not an order, not a payment, not a refund, not a
 * checkout, not a line item. A diver who missed a boat may be owed a refund,
 * may owe the shop the fare, or may be a regular the owner waves through, and
 * which of those it is is a decision a person makes on the shop's own terms.
 * The counter's job is to say the seat is free; the money stays where every
 * other money decision in this product lives — with a human, on the order.
 */

/**
 * Why the mark was refused, or that it landed. Every gate code but `eligible`
 * is a refusal a staffer can be told about, plus the two this layer adds: a
 * booking this shop cannot see, and a recorder who is not its staff.
 */
export type MarkNoShowOutcome =
  | { ok: true; bookingId: string; tripId: string; personName: string }
  | { ok: false; reason: Exclude<NoShowGate, "eligible"> | "not_found" | "staff_not_found" };

export type UndoNoShowOutcome =
  | {
      ok: true;
      bookingId: string;
      tripId: string;
      /**
       * The seat is back (`applied`), the observation is recorded and waiting
       * (`pending`), or this tap was already recorded and since set aside
       * (`dismissed`): a resend of it seats nobody.
       */
      state: "applied" | "pending" | "dismissed";
    }
  | {
      ok: true;
      bookingId: string;
      tripId: string;
      /** Recorded, and open: the departure cannot take the diver back yet, and says why. */
      state: "conflict";
      conflict: BoardingObservationConflict;
    }
  | Extract<RecordObservationOutcome, { ok: false }>;

/**
 * The person recording this is staff at this shop, right now.
 *
 * Same two-line shape `src/features/boarding/check-in/store.ts` uses for its own arrival writers:
 * `loadActiveStaffRoles` has already proven the person is this shop's, alive
 * and holding an active account, so `isStaff` is the only question left.
 */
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
 * **Record that a diver never turned up, and free their seat.**
 *
 * The gate runs twice: once on the surface, to decide whether the door is
 * drawn at all, and once here against rows read under `FOR UPDATE`. The second
 * run is the one that counts — between a staffer looking at the row and
 * tapping it, the crew can record that diver aboard, another device can mark
 * the same seat, or the weather can call the day off, and a door drawn ten
 * seconds ago is not evidence of anything.
 *
 * `publishManifestEvent` fires after the transaction commits, because a seat
 * leaving the expected list is the change most likely to land while a captain
 * is already walking to the boat with a phone in their hand.
 *
 * **It writes nothing to the arrival trail, and that is the point**. Missing the boat is not the
 * desk taking back what it saw: a staffer
 * stood in front of this diver at 06:40 and tapped them in, and that happened
 * whatever the seat becomes afterwards. The trail is an append-only record of
 * sightings, so the only rows it takes are a new statement about who was seen
 * — and the retraction it *does* take is `undoCheckInBooking`'s, where the desk
 * is saying it was wrong about that. The standing `arrived` row left here is
 * why the diver reads as checked in again once `undoBookingNoShow` below puts
 * the seat back, with nothing written about arrival.
 *
 * It does **not** survive as a dive day: the two dive-day readers do not let
 * that row outrank the status this
 * writes; the mark is later than the sighting and made by a person looking at
 * the empty space, so it is the newer statement and it wins
 * (`peopleWhoDivedBefore`, src/db/after-the-dive/executed-dives.ts).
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
    // Another shop's booking id, or one whose departure has been taken off the
    // board, is simply not found — a staff surface must never learn that a row
    // it may not see exists.
    if (!seat) return { ok: false, reason: "not_found" };
    // The seat's name: on a held seat the one it was booked under, never the
    // matched person's.
    const personName = seatName(seat.fullName, seat);

    const gate = noShowGate({
      bookingStatus: seat.status,
      // Read without a lock of its own, and correct only because the rail takes
      // the *booking* row `FOR UPDATE` too (`recordRollCall`, src/db/boarding/manifests/).
      // That is the shared object: while this transaction holds it, no roll
      // call can commit, so "the crew has not put them on the water" cannot go
      // stale between this line and the update below. Before that lock existed
      // the two shared no object at all and it could — `roll-call.postgres.test.ts`
      // races them for real and goes red the moment the lock is taken back out.
      //
      // Any checkpoint, and both of the crew's own statements that mean the
      // diver went to sea (`onTheWaterByRollCall`): one counted at the second
      // site has no departure event at all, and one recorded as not back after
      // a dive is a missing-diver row on the manifest rather than an absence.
      // Reading the dock's `boarded` alone left this refusal silent about
      // exactly the divers `inAfterDivePopulation` (src/features/day/today/today-reader.ts) says are
      // at risk in the water. The dock's own `not_boarded` is the other
      // direction and stays eligible: there it means "never left".
      onTheWater: await onTheWaterByRollCall(tx, input.shopId, seat.tripId, seat.id),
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
    await spendSightingsOfReleasedSeat(tx, input.shopId, seat.id, now);
    // The released seat is not the diver's to pay for any more (dde-3 #3).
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
 * **"They're here": take the mark back**, for the diver who walks in as the
 * lines come off.
 *
 * The release was real, so by the time somebody taps the seat may have been
 * sold. It used to be one locked transaction that either put the seat back or
 * refused, and a refusal (or a lock wait behind a schedule write on the same
 * departure) left no record that the diver was standing at the dock. Now the
 * tap is an observation first (`recordBoardingObservation`): it commits without
 * waiting on the departure, idempotent by the form's own `clientKey`, and from
 * then on it holds the freed seat in every capacity count. The seat is then
 * allocated under the departure's lock (`settleBoardingObservations`), with a
 * one-second wait so the tap stays quick: `applied` puts the seat back as the
 * undo always did, `conflict` keeps the observation open with the reason (the
 * seat was sold, the course is full, the boat was called off) on the departure
 * and the board, and `pending` means the departure was busy and the retry after
 * the response or the shop tick will settle it.
 *
 * Both limits, the course gates and the cancelled and turned-away boundaries
 * are the ones the old undo asked (`observationPrecheck`, then the count);
 * nothing here grants a seat the old undo would have refused.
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
  // Not in this pass: another pass holds the row (`SKIP LOCKED`) or already
  // settled it. Read where it stands rather than guess.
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

/**
 * Settle a departure's observations with the ordinary lock wait: after the
 * response (`automatic`, which never boards a boat that has left) or on a
 * staffer's Try again (`desk`).
 */
export async function settleDockObservations(
  db: AppDb,
  input: { shopId: string; tripId: string; by: "desk" | "automatic" },
): Promise<void> {
  await settleBoardingObservations(db, { ...input, wait: "bounded" });
}

/**
 * **What the shop can do once the seat comes free** — sell it to somebody
 * waiting, or give the diver who missed another day.
 *
 * Wait list first, a rebooking for that diver second, nothing third — the
 * precedence itself lives in `salvageOffer`, so the surface and this reader
 * can never disagree about which offer outranks which.
 *
 * Wait-list entries already invited are filtered out here rather than counted
 * and struck through: the count is what a staffer reads in one glance while
 * somebody waits at the desk, and a number that includes people already
 * chased is a number that sends two staff after the same diver.
 *
 * The board read is skipped entirely when there is a wait list, because on
 * that path it is a query nobody asked for — the same reason the public trip
 * page reads its own board only for a full boat.
 */
export async function noShowSalvage(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    /** The divers who missed: a day is offered to each only if they could book it. */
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

  // **One read of the trip, its wait list and the board for every no-show**
  //: the desk used to run this whole chain
  // once per diver who missed, one after another. The wait list and the trip
  // go out together; the board only when nobody is waiting.
  // **A wait list switched off counts nobody** (the Features page): its offer
  // could not be sent, so the desk is shown the
  // rebooking instead of a list it cannot use.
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

  // The storefront's own reader, with `hasSpace`, so a day offered at the
  // counter is one the diver who missed could actually be moved onto, and a
  // private charter is never offered. Bounded rather than paged for the reason
  // the public trip page gives: `similarDepartures` needs a pool, not a page.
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
  // Every similar day, ranked, then only those *this* diver could book from
  // the offer's link (`departureOpenToDiver`: a seat they already hold, a card
  // the day asks that they lack, a course at its ratio). Dive-domain review of
  // layer 8, F1: the panel promises the day is theirs to take. Each diver's
  // walk is their own, and the divers go side by side.
  //
  // **A few days at a time, not one**: each
  // diver's walk asked one candidate, waited, then asked the next, over up to
  // fifty. Now it asks the next `SALVAGE_STEP` together and keeps the passes
  // in rank order, so the days offered are exactly the ones the one-at-a-time
  // walk would have found, usually in one round instead of several. The bound
  // is per diver: `SALVAGE_STEP` questions in flight for each, with the divers
  // themselves side by side.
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

/** As many days as `similarDepartures` offers by default, for the same reason. */
const SALVAGE_DAYS = 2;

/** Candidates asked together in a diver's salvage walk: twice the days it keeps. */
const SALVAGE_STEP = 4;
