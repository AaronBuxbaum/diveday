import {
  and,
  eq,
  getViewSelectedFields,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
} from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import type { AppDb, DbExecutor } from "@/db/client";
import { notificationProviderForDb, sendNotification } from "@/db/messages/notifications";
import {
  flySafeCorrectionLease,
  leaseClaim,
  leaseCleared,
  leaseFree,
  leaseHeldBy,
} from "@/db/platform/lease";
import { freshEachTurn, isTransactionExecutor } from "@/db/platform/query-helpers";
import { bookings, people, shops, trips } from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import { seatHeld } from "@/db/trips/trips-queries";
import {
  type Notification,
  type NotificationDelivery,
  type NotificationProvider,
  notificationProviderSignal,
  recipientLocale,
} from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import {
  type FlySafeExposure,
  openFlySafeExposures,
  sealFlySafeExposures,
} from "./fly-safe-exposures";
import { readReminderFlySafeHours } from "./fly-safe-plan";
import { lockLiveFlySafeBooking } from "./fly-safe-queued";

/**
 * Correct an interval that no longer matches the diver's current itinerary.
 * The provider's actual recipient is sealed with shop and seat identifiers;
 * legacy or unreadable snapshots are left for staff to follow up.
 */

/**
 * How long after the boat is due back a correction is still worth sending:
 * the longest wait the night-before email can say (`flySafeHours`, at most 48).
 * Past it, every figure the diver was told has run out on its own.
 */
export const FLY_SAFE_CORRECTION_WINDOW_MS = 48 * HOUR_MS;

/** Expired workers may be retried; provider acceptance can therefore be duplicated after a crash. */
export const FLY_SAFE_CORRECTION_LEASE_MS = 15 * 60 * 1000;

const MAX_AUTOMATIC_CORRECTION_CLAIMS = 3;

/** Reconcile the seat's current departure after a reminder is accepted or its delivery is uncertain. */
export async function correctFlySafeForBooking(
  db: AppDb,
  input: { shopId: string; bookingId: string; now?: Date; emailProvider?: NotificationProvider },
): Promise<FlySafeCorrectionOutcome> {
  const [seat] = await db
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!seat) return { told: 0, failed: 0, unreached: [] };
  return sendFlySafeCorrections(db, { ...input, tripId: seat.tripId });
}

/** Retry unqueued or refused corrections on the next scheduled reminder pass. */
export async function retryOwedFlySafeCorrections(
  db: AppDb,
  input: { now: Date; emailProvider: NotificationProvider },
): Promise<void> {
  const due = await db
    .selectDistinct({ shopId: trips.shopId, tripId: trips.id })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .where(
      and(
        seatHeld,
        isNotNull(bookings.flySafeHoursTold),
        isNull(bookings.flySafeCorrectedAt),
        eq(trips.status, "scheduled"),
        notRehearsal(trips),
        gte(trips.endsAt, new Date(input.now.getTime() - FLY_SAFE_CORRECTION_WINDOW_MS)),
      ),
    );
  for (const trip of due) {
    try {
      const outcome = await sendFlySafeCorrections(db, { ...trip, ...input, automatic: true });
      if (outcome.unreached.length)
        log("reminder.fly_safe_correction_unreached", "error", {
          shopId: trip.shopId,
          count: outcome.unreached.length,
        });
    } catch (error) {
      log("reminder.fly_safe_correction_retry_failed", "error", {
        shopId: trip.shopId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }
}

/** Recheck the current seats of the affected people after an itinerary change. */
async function correctFlySafeForPeople(
  db: AppDb,
  input: { shopId: string; personIds: string[]; now?: Date; emailProvider?: NotificationProvider },
): Promise<FlySafeCorrectionOutcome> {
  const total: FlySafeCorrectionOutcome = { told: 0, failed: 0, unreached: [] };
  if (!input.personIds.length) return total;
  const seats = await db
    .select({ id: bookings.id, tripId: bookings.tripId, personId: bookings.personId })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        inArray(bookings.personId, input.personIds),
        seatHeld,
        isNotNull(bookings.flySafeHoursTold),
        isNull(bookings.flySafeCorrectedAt),
      ),
    );
  for (const seat of seats) {
    const result = await sendFlySafeCorrections(db, {
      shopId: input.shopId,
      tripId: seat.tripId,
      bookingId: seat.id,
      expectedPersonId: seat.personId,
      now: input.now,
      emailProvider: input.emailProvider,
    });
    total.told += result.told;
    total.failed += result.failed;
    total.unreached.push(...result.unreached);
  }
  return total;
}

/** Recheck every current seat of people whose itinerary includes a changed trip. */
export async function correctFlySafeForTripChange(
  db: AppDb,
  input: { shopId: string; tripId: string; now?: Date; emailProvider?: NotificationProvider },
): Promise<FlySafeCorrectionOutcome> {
  const affected = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.shopId, input.shopId), eq(bookings.tripId, input.tripId)));
  return correctFlySafeForPeople(db, {
    ...input,
    personIds: [...new Set(affected.map((seat) => seat.personId))],
  });
}

/** A moved seat changes both its former and new itinerary, not just its own reminder. */
export async function correctFlySafeForPerson(
  db: AppDb,
  input: { shopId: string; personId: string; now?: Date; emailProvider?: NotificationProvider },
): Promise<FlySafeCorrectionOutcome> {
  return correctFlySafeForPeople(db, { ...input, personIds: [input.personId] });
}

/**
 * What a pass did: how many corrections went, how many did not go now
 * (`failed`, which counts a send queued for the next pass), and the divers it
 * could not reach at all (no address, a refused send), by name, so the
 * staffer who ticked the box knows whom to call.
 */
export type FlySafeCorrectionOutcome = { told: number; failed: number; unreached: string[] };

async function mutateFlySafeExposure(
  db: AppDb,
  input: {
    seatId: string;
    shopId: string;
    tripId: string;
    leaseId: string;
    expectedPersonId?: string;
    now: Date;
    change: (entries: FlySafeExposure[]) => void;
    finish?: boolean;
    executor?: DbExecutor;
  },
): Promise<boolean> {
  const update = async (tx: DbExecutor) => {
    const seat = await lockLiveFlySafeBooking(tx, input.shopId, input.seatId);
    if (
      !seat ||
      seat.flySafeCorrectionLeaseId !== input.leaseId ||
      seat.tripId !== input.tripId ||
      (input.expectedPersonId && seat.personId !== input.expectedPersonId) ||
      seat.status !== "booked" ||
      !seat.flySafeRecipientSealed
    )
      return false;
    const entries = openFlySafeExposures(seat.flySafeRecipientSealed, input.shopId, input.seatId);
    if (!entries) return false;
    input.change(entries);
    const sealed = sealFlySafeExposures(entries, input.shopId, input.seatId);
    if (!sealed) return false;
    await tx
      .update(bookings)
      .set({
        flySafeRecipientSealed: sealed,
        ...(input.finish
          ? {
              ...leaseCleared(flySafeCorrectionLease),
              flySafeCorrectedAt:
                !seat.flySafeRecipientUnknown && entries.every((entry) => entry.corrected)
                  ? input.now
                  : null,
            }
          : {}),
      })
      .where(
        and(
          eq(bookings.id, input.seatId),
          eq(bookings.shopId, input.shopId),
          leaseHeldBy(flySafeCorrectionLease, input.leaseId),
        ),
      );
    return true;
  };
  const executor = input.executor ?? db;
  return isTransactionExecutor(executor) ? update(executor) : executor.transaction(update);
}

async function sendFlySafeCorrectionUnderFence(
  db: AppDb,
  input: {
    notification: Notification;
    provider: NotificationProvider;
    expectedPersonId: string;
    expectedTripId: string;
    exposureId: string;
    leaseId: string;
    now: Date;
  },
): Promise<NotificationDelivery | null> {
  const notification = input.notification;
  if (notification.kind !== "fly_safe_correction") return null;
  return withErasureCoordinatedBookingSend(
    db,
    {
      shopId: notification.shopId,
      bookingId: notification.seatId,
      expectedPersonId: input.expectedPersonId,
      expectedTripId: input.expectedTripId,
    },
    async (tx) => {
      const delivery = await sendNotification(tx, notification, input.provider, {
        signal: notificationProviderSignal(),
      });
      if (
        delivery.status === "sent" ||
        (delivery.status === "failed" && delivery.retryable && delivery.retryQueued === true)
      ) {
        await mutateFlySafeExposure(db, {
          seatId: notification.seatId,
          shopId: notification.shopId,
          tripId: input.expectedTripId,
          leaseId: input.leaseId,
          expectedPersonId: input.expectedPersonId,
          now: input.now,
          change: (values) => {
            const entry = values.find(
              (value) =>
                value.id === input.exposureId && value.correctionId === notification.correctionId,
            );
            if (entry) entry.corrected = true;
          },
          executor: tx,
        });
      }
      return delivery;
    },
  );
}

type FlySafeCorrectionsInput = {
  shopId: string;
  tripId: string;
  /** Limit a move or reminder reconciliation to the affected seat. */
  bookingId?: string;
  /** Fence a seat discovered for a particular person against reassignment. */
  expectedPersonId?: string;
  /** Limit background retries; an explicit staff action may try again. */
  automatic?: boolean;
  now?: Date;
  emailProvider?: NotificationProvider;
  /** The one send door; a test passes one that throws to prove the put-back. */
  send?: (
    db: AppDb,
    notification: Notification,
    provider?: NotificationProvider,
  ) => Promise<NotificationDelivery>;
};

/** The departure as the correction needs it, or null when it is past correcting. */
async function correctableDeparture(db: AppDb, input: FlySafeCorrectionsInput, now: Date) {
  const [row] = await db
    .select({ trip: getViewSelectedFields(trips), shop: shops })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), notRehearsal(trips)))
    .limit(1);
  if (row?.trip.status !== "scheduled") return null;
  // biome-ignore lint/plugin/departureOffset: the longest fly-safe wait after the boat is due back, not a lateness grace
  if (now.getTime() > row.trip.endsAt.getTime() + FLY_SAFE_CORRECTION_WINDOW_MS) return null;
  return row;
}

type Departure = NonNullable<Awaited<ReturnType<typeof correctableDeparture>>>;

/** Each seat told a wait that is no longer the right one, with the wait it should have now. */
async function staleSeatPlans(
  db: AppDb,
  input: FlySafeCorrectionsInput,
  { trip, shop }: Departure,
  now: Date,
): Promise<Map<string, number | null>> {
  // A held seat is corrected too, using the original recipient snapshot.
  const owed = await db
    .select({
      id: bookings.id,
      personId: bookings.personId,
      participantType: bookings.participantType,
      hours: bookings.flySafeHoursTold,
      recipient: bookings.flySafeRecipientSealed,
      unknown: bookings.flySafeRecipientUnknown,
    })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, input.shopId)))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, trip.id),
        input.bookingId ? eq(bookings.id, input.bookingId) : undefined,
        input.expectedPersonId ? eq(bookings.personId, input.expectedPersonId) : undefined,
        seatHeld,
        isNotNull(bookings.flySafeHoursTold),
        isNull(bookings.flySafeCorrectedAt),
        // An active lease is a cheap nonlocking exclusion for workers that
        // arrive after another provider call began. The atomic UPDATE below
        // still arbitrates simultaneous claimers and rechecks the same bound.
        leaseFree(flySafeCorrectionLease, now),
      ),
    );
  const plans = new Map<string, number | null>();
  const hoursBySeat = await readReminderFlySafeHours(
    db,
    shop,
    owed.map((seat) => ({ ...seat, trip })),
  );
  for (const [index, seat] of owed.entries()) {
    const hours = hoursBySeat[index] ?? null;
    const entries = seat.recipient ? openFlySafeExposures(seat.recipient, shop.id, seat.id) : null;
    if (
      seat.unknown ||
      !entries ||
      entries.some((entry) => !entry.corrected && entry.hours !== hours)
    ) {
      plans.set(seat.id, hours);
    }
  }
  return plans;
}

/** Claim those seats under one lease, so no other worker sends the same correction. */
function claimSeatsToCorrect(
  db: AppDb,
  input: FlySafeCorrectionsInput,
  claim: {
    seatIds: string[];
    leaseId: string;
    lease: ReturnType<typeof flySafeCorrectionLease.columns>;
  },
  now: Date,
) {
  return db
    .update(bookings)
    .set({
      ...claim.lease,
      flySafeCorrectionId: claim.leaseId,
      flySafeCorrectionAttempts: sql`${bookings.flySafeCorrectionAttempts} + 1`,
    })
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        input.expectedPersonId ? eq(bookings.personId, input.expectedPersonId) : undefined,
        seatHeld,
        isNotNull(bookings.flySafeHoursTold),
        inArray(bookings.id, claim.seatIds),
        isNull(bookings.flySafeCorrectedAt),
        input.automatic
          ? lt(bookings.flySafeCorrectionAttempts, MAX_AUTOMATIC_CORRECTION_CLAIMS)
          : undefined,
        leaseFree(flySafeCorrectionLease, now),
      ),
    )
    .returning({
      id: bookings.id,
      personId: bookings.personId,
      recipient: bookings.flySafeRecipientSealed,
    });
}

type ClaimedSeat = Awaited<ReturnType<typeof claimSeatsToCorrect>>[number];
type Recipient = Awaited<ReturnType<typeof correctionRecipients>>[number];

function correctionRecipients(db: AppDb, shopId: string, claimed: ClaimedSeat[]) {
  return db
    .select({
      id: people.id,
      fullName: people.fullName,
      email: people.email,
      locale: people.locale,
    })
    .from(people)
    .where(
      and(
        eq(people.shopId, shopId),
        inArray(
          people.id,
          claimed.map((seat) => seat.personId),
        ),
      ),
    );
}

/** One pass over the claimed seats: what they share, and where the result is counted. */
type CorrectionRun = {
  input: FlySafeCorrectionsInput;
  departure: Departure;
  leaseId: string;
  now: Date;
  provider: NotificationProvider;
  outcome: FlySafeCorrectionOutcome;
};

function countUnreached(run: CorrectionRun, person: Recipient | undefined): void {
  run.outcome.failed += 1;
  run.outcome.unreached.push(person?.fullName ?? "");
}

function wentOrQueued(delivery: NotificationDelivery): boolean {
  return (
    delivery.status === "sent" ||
    (delivery.status === "failed" && delivery.retryable === true && delivery.retryQueued === true)
  );
}

/** Send one address its correction; `lease_lost` when another worker holds the seat now. */
async function correctExposure(
  db: AppDb,
  run: CorrectionRun,
  seat: ClaimedSeat,
  person: Recipient,
  exposure: FlySafeExposure,
): Promise<"done" | "lease_lost"> {
  const { input, leaseId, now, provider, outcome } = run;
  const { trip, shop } = run.departure;
  if (!exposure.email) {
    countUnreached(run, person);
    return "done";
  }
  const correctionId = crypto.randomUUID();
  const prepared = await mutateFlySafeExposure(db, {
    seatId: seat.id,
    shopId: shop.id,
    tripId: trip.id,
    leaseId,
    expectedPersonId: input.expectedPersonId,
    now,
    change: (values) => {
      const entry = values.find((value) => value.id === exposure.id);
      if (entry && !entry.corrected) entry.correctionId = correctionId;
    },
  });
  if (!prepared) return "lease_lost";
  await db
    .update(bookings)
    .set({ flySafeCorrectionId: correctionId })
    .where(
      and(
        eq(bookings.id, seat.id),
        eq(bookings.shopId, shop.id),
        leaseHeldBy(flySafeCorrectionLease, leaseId),
      ),
    );
  const notification: Notification = {
    kind: "fly_safe_correction",
    correctionId,
    seatId: seat.id,
    shopId: shop.id,
    to: exposure.email,
    locale: recipientLocale(person.locale, shop.defaultLocale),
    shopName: shop.name,
    tripTitle: trip.title,
    startsAt: trip.startsAt,
    timezone: shop.timezone,
  };
  const delivery = input.send
    ? await input.send(db, notification, provider)
    : await sendFlySafeCorrectionUnderFence(db, {
        notification,
        provider,
        expectedPersonId: seat.personId,
        expectedTripId: trip.id,
        exposureId: exposure.id,
        leaseId,
        now,
      });
  if (delivery === null) {
    countUnreached(run, person);
    return "done";
  }
  if (input.send && wentOrQueued(delivery)) {
    await mutateFlySafeExposure(db, {
      seatId: seat.id,
      shopId: shop.id,
      tripId: trip.id,
      leaseId,
      expectedPersonId: input.expectedPersonId,
      now,
      change: (values) => {
        const entry = values.find(
          (value) => value.id === exposure.id && value.correctionId === correctionId,
        );
        if (entry) entry.corrected = true;
      },
    });
  }
  if (!wentOrQueued(delivery)) countUnreached(run, person);
  else if (delivery.status === "sent") outcome.told += 1;
  else outcome.failed += 1;
  return "done";
}

/** Correct every address one seat's reminder went to; true once the seat's claim is finished with. */
async function correctSeat(
  db: AppDb,
  run: CorrectionRun,
  seat: ClaimedSeat,
  person: Recipient | undefined,
  plan: number | null | undefined,
): Promise<boolean> {
  const { trip, shop } = run.departure;
  const entries = seat.recipient ? openFlySafeExposures(seat.recipient, shop.id, seat.id) : null;
  if (!person || !entries) {
    countUnreached(run, person);
    return false;
  }
  const [current] = await freshEachTurn(
    db
      .select({ unknown: bookings.flySafeRecipientUnknown })
      .from(bookings)
      .where(and(eq(bookings.id, seat.id), eq(bookings.shopId, shop.id))),
  );
  if (current?.unknown) countUnreached(run, person);
  for (const exposure of entries) {
    if (exposure.corrected || exposure.hours === plan) continue;
    if ((await correctExposure(db, run, seat, person, exposure)) === "lease_lost") break;
  }
  return mutateFlySafeExposure(db, {
    seatId: seat.id,
    shopId: shop.id,
    tripId: trip.id,
    leaseId: run.leaseId,
    expectedPersonId: run.input.expectedPersonId,
    now: run.now,
    change: () => {},
    finish: true,
  });
}

/**
 * **Send each diver told a fly-safe wait the one correction**.
 *
 * Only for a live, scheduled, non-rehearsal departure within the 48-hour
 * window, and a live seat whose recorded interval differs from the current
 * full-itinerary plan or no longer has a numeric plan. The correction goes
 * to the protected original reminder recipient, including held seats.
 *
 * A lease prevents concurrent workers from sending the same correction. A
 * crashed worker's lease expires; a crash after provider acceptance may send
 * a duplicate. The corrected timestamp is written only after acceptance or
 * confirmed queue persistence, and a token fences a superseded worker.
 */
export async function sendFlySafeCorrections(
  db: AppDb,
  input: FlySafeCorrectionsInput,
): Promise<FlySafeCorrectionOutcome> {
  const outcome: FlySafeCorrectionOutcome = { told: 0, failed: 0, unreached: [] };
  const now = input.now ?? nowDate();
  const departure = await correctableDeparture(db, input, now);
  if (!departure) return outcome;
  const plans = await staleSeatPlans(db, input, departure, now);
  if (plans.size === 0) return outcome;
  const { token: leaseId, set: lease } = leaseClaim(
    flySafeCorrectionLease,
    now,
    FLY_SAFE_CORRECTION_LEASE_MS,
  );
  const claimed = await claimSeatsToCorrect(
    db,
    input,
    { seatIds: [...plans.keys()], leaseId, lease },
    now,
  );
  if (claimed.length === 0) return outcome;

  const recipients = await correctionRecipients(db, input.shopId, claimed);
  const personById = new Map(recipients.map((person) => [person.id, person]));
  const run: CorrectionRun = {
    input,
    departure,
    leaseId,
    now,
    provider: notificationProviderForDb(input.emailProvider),
    outcome,
  };
  // A seat leaves this set only once its correction went or was queued; what is left at any exit, a throw too, has its claim put back.
  const unsent = new Set(claimed.map((seat) => seat.id));
  try {
    for (const seat of claimed) {
      const person = personById.get(seat.personId);
      if (await correctSeat(db, run, seat, person, plans.get(seat.id))) unsent.delete(seat.id);
    }
  } finally {
    if (unsent.size > 0) {
      await db
        .update(bookings)
        .set(leaseCleared(flySafeCorrectionLease))
        .where(
          and(
            eq(bookings.shopId, input.shopId),
            leaseHeldBy(flySafeCorrectionLease, leaseId),
            inArray(bookings.id, [...unsent]),
          ),
        );
    }
  }
  return outcome;
}
