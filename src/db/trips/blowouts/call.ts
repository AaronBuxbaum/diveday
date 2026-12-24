import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { departureMayBeAtSea } from "@/db/boarding/aboard-at-sea";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { bookingRecipient } from "@/db/bookings/booking-address";
import { releasePackageCoverageForBooking } from "@/db/bookings/bookings";
import { readCertificationEvidence } from "@/db/certifications/certification-evidence";
import type { AppDb } from "@/db/client";
import { flushUrgentCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import {
  queueBookingRefundOnShopCancellation,
  refundBookingOnShopCancellation,
  shopCancellationPaymentStory,
} from "@/db/money/refunds";
import { freshEachTurn, queryAll } from "@/db/platform/query-helpers";
import type { BlowoutCause, BlowoutMessageStatus } from "@/db/schema";
import {
  bookings,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripBlowoutDivers,
  tripBlowouts,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { listCourseSeatsInTraining } from "@/db/training/certifications-in-training";
import {
  currentBlowoutOffers,
  scopedNonBoatPreferenceIds,
  scopedWeatherCallTripIds,
} from "@/db/trips/blowout-alternatives";
import { textBlowoutSeat } from "@/db/trips/blowout-texts";
import { type DepartureCallChannels, departureCallTexter } from "@/db/trips/departure-call-texts";
import { lockTripRevisionNotificationFence } from "@/db/trips/trip-revision-notification-fence";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { rollCallStartedOn } from "@/db/trips/trips-record";
import { setTripStatus } from "@/db/trips/trips-record-status";
import {
  departureCallMoney,
  type Notification,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { log } from "@/lib/platform/log";
import { firstRow, mustExist } from "@/lib/platform/must-exist";
import { publicSchedulePath, publicTripPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { parseBlowoutPreferences } from "@/lib/trips/blowout-preferences";
import { departureUnderway } from "@/lib/trips/day-blowout";

/**
 * The blow-out cascade (docs ADR 20260804-blowout-cascade, glossary
 * **Blow-out**): a shop-called weather cancellation of one departure, plus the
 * per-diver follow-through — one message each with the cancellation, their
 * money story, and the alternatives they qualify for — and the staff-readable
 * record of where every diver stands.
 *
 * **Send once, resume always.** The cascade is two phases. Phase one is a
 * transaction: cancel the trip through the same `setTripStatus` the plain
 * cancel uses, create the blow-out record, and snapshot every active booking
 * into a `pending` diver row. Phase two walks the pending rows *outside* the
 * transaction, sending one message per row and settling each row's status as
 * it goes. A crash, a timeout, or a provider failure mid-walk leaves the
 * unsent rows `pending` — calling the blow-out again picks up exactly those
 * rows and no others, and the notification's idempotency key (the diver row's
 * own id) means even a racing double-tap converges on one send per diver.
 *
 * **Money moves here, in phase two.** Each claimed row is refunded before its
 * message is composed, through `refundBookingOnShopCancellation` — the same
 * Stripe path as a diver-initiated cancel with the window/forfeit arithmetic
 * removed, because a window is a rule about a diver changing their mind and the
 * shop just cancelled the trip (ADR 20260813-shop-cancellation-refunds-itself).
 * The message then says what actually happened rather than that the money is
 * safe. A counter payment or a disconnected account still lands on the staff
 * path behind the H-20260724-staff-role-reach refund role, and the diver is told that in as many
 * words. Refunding inside the claim keeps it once-per-diver, and a booking that
 * already reads `refunded` is a no-op, so a resume never reverses twice.
 */

export type CallBlowoutOutcome =
  | {
      ok: true;
      blowoutId: string;
      /** True when the blow-out already existed and this call only resumed the sends. */
      resumed: boolean;
      /** Divers in the cascade, however their messages settled. */
      total: number;
      sent: number;
      /** Handed to the durable retry queue — it owns these sends now. */
      queued: number;
      failed: number;
      noEmail: number;
      /** Divers who also got the call by text (WhatsApp, else SMS). */
      texted: number;
    }
  | {
      ok: false;
      /**
       * `trip_departed`: underway — past its start time or boarding begun
       * (`departureUnderway`). `failed`: a day call's setup for this departure
       * threw; it was not cancelled (`callDayBlowout`).
       */
      reason: "not_found" | "trip_departed" | "failed" | "invalid_alternatives";
    };

/**
 * What happens to the money when a call-off cancels paid seats (H-20261013-call-off-queues-refunds).
 * `release` sends the card captures back at once; `queue` leaves them captured
 * for a refund holder to release, because the person who called it off may not
 * move money (`can(…, "refund")`, H-20260724-staff-role-reach). A system caller (the head-count sweep) is
 * never a person with a role and releases.
 */
export type BlowoutRefundMode = "release" | "queue";

export type CallBlowoutInput = {
  shopId: string;
  tripId: string;
  calledByPersonId: string;
  now?: Date;
  /**
   * Why it is off, which is what each diver is told. Weather unless said
   * otherwise; a repeating trip's "Cancel every upcoming date" passes
   * `run_ended` (`cancelFutureSeriesTrips`). Read when the record is created,
   * and when a reinstated trip is called off again; a resume of a trip still
   * cancelled keeps the cause the call was made with.
   */
  cause?: BlowoutCause;
  /** Whether the refunds go back now or wait for a refund holder. Release unless said. */
  preferredAlternativeTripIds?: readonly string[];
  refunds?: BlowoutRefundMode;
  /** Injectable for tests; defaults to the environment-configured provider. */
  provider?: NotificationProvider;
  /** Injectable for tests; defaults to the environment-configured Stripe seam. */
  checkout?: CheckoutProvider;
  /** Injectable for tests; the text transports default to the environment's. */
  texts?: DepartureCallChannels;
};

export async function callTripBlowout(
  db: AppDb,
  input: CallBlowoutInput,
): Promise<CallBlowoutOutcome> {
  const selected = parseBlowoutPreferences(input.preferredAlternativeTripIds ?? []);
  if (!selected) return { ok: false, reason: "invalid_alternatives" };
  const now = input.now ?? nowDate();
  const setup = await setUpTripBlowout(db, input, now);
  if (!setup.ok) return setup;
  const outcome = await finishTripBlowout(db, input, setup, now);
  // Its crew hear it is off now (ADR 20261009-crew-hear-about-their-boats).
  await flushUrgentCrewNotices(db, { shopId: input.shopId, tripIds: [input.tripId], now });
  return outcome;
}

type BlowoutSetup = Extract<Awaited<ReturnType<typeof setUpTripBlowout>>, { ok: true }>;

/**
 * Phase one: the durable facts (trip canceled, blow-out recorded, roster
 * snapshotted) land together or not at all.
 */
async function setUpTripBlowout(
  db: AppDb,
  input: CallBlowoutInput,
  now: Date,
  alsoCalled: readonly string[] = [],
) {
  return db.transaction(async (tx) => {
    // Match reschedule dispatch ordering: fence before taking the trip row.
    await lockTripRevisionNotificationFence(tx, input.shopId, input.tripId, "revision-write");
    const [trip] = await tx
      .select()
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, input.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!trip) return { ok: false as const, reason: "not_found" as const };

    const [existing] = await tx
      .select({
        id: tripBlowouts.id,
        cause: tripBlowouts.cause,
        preferredAlternativeTripIds: tripBlowouts.preferredAlternativeTripIds,
        sameCallTripIds: tripBlowouts.sameCallTripIds,
      })
      .from(tripBlowouts)
      .where(and(eq(tripBlowouts.tripId, input.tripId), eq(tripBlowouts.shopId, input.shopId)))
      .limit(1);

    // **A boat that may be on the water is never called off** (dive-domain
    // review): from its start time, or from the first boarding or
    // roll-call event, it is underway (`departureUnderway`) — cancelling it then
    // would hand roll call a cancelled trip with people aboard. An *existing*
    // cascade may still be resumed afterwards: its messages are about a
    // cancellation that already happened. A *scheduled* trip with a record is
    // not a resume but a fresh call — it was blown out, then reinstated — so
    // it is asked the same question.
    const freshCall = !existing || trip.status === "scheduled";
    if (freshCall) {
      const [started] = await tx
        // The id as a value, not the column: in a single-table select the
        // column renders unqualified and would bind inside the subquery.
        .select({ started: rollCallStartedOn(trip.id) })
        .from(trips)
        .where(eq(trips.id, trip.id));
      // The crew may also have taken the boat out before its time, or hold a
      // diver aboard (`departureMayBeAtSea`, H-20261015-aboard-diver-removal-at): the stricter of the two.
      if (
        departureUnderway(
          { startsAt: trip.startsAt, rollCallStarted: Boolean(started?.started) },
          now,
        ) ||
        (await departureMayBeAtSea(tx, {
          shopId: input.shopId,
          tripId: input.tripId,
          startsAt: trip.startsAt,
          now,
        }))
      ) {
        return { ok: false as const, reason: "trip_departed" as const };
      }
    }

    let blowoutId = existing?.id;
    // A recorded call keeps its original preference intent, even when resumed with different form data.
    const preferredAlternativeTripIds =
      existing?.preferredAlternativeTripIds ??
      (await scopedNonBoatPreferenceIds(tx, input.shopId, input.preferredAlternativeTripIds ?? [], [
        input.tripId,
        ...alsoCalled,
      ]));
    if (preferredAlternativeTripIds === null)
      return { ok: false as const, reason: "invalid_alternatives" as const };
    const sameCallTripIds =
      existing?.sameCallTripIds ?? (await scopedWeatherCallTripIds(tx, input.shopId, alsoCalled));
    if (trip.status === "scheduled") {
      await setTripStatus(tx, {
        shopId: input.shopId,
        tripId: input.tripId,
        status: "cancelled",
        now,
        actorPersonId: input.calledByPersonId,
      });
    }

    // A resume keeps the cause the call was made with; a fresh call on a
    // reinstated date says why it is off *now* (a run cancel after an old
    // weather call is `run_ended`, never the weather).
    const cause: BlowoutCause =
      existing && !freshCall ? existing.cause : (input.cause ?? "weather");
    if (existing && freshCall && existing.cause !== cause) {
      await tx.update(tripBlowouts).set({ cause }).where(eq(tripBlowouts.id, existing.id));
    }
    if (!blowoutId) {
      const [created] = await tx
        .insert(tripBlowouts)
        .values({
          shopId: input.shopId,
          tripId: input.tripId,
          calledByPersonId: input.calledByPersonId,
          calledAt: now,
          cause,
          preferredAlternativeTripIds,
          sameCallTripIds,
        })
        .returning({ id: tripBlowouts.id });
      blowoutId = mustExist(created, "the call just recorded").id;
    }

    const callId = blowoutId;
    // Snapshot every seat the cancellation strands. `onConflictDoNothing`
    // over the booking-unique index makes a resume additive-only: rows that
    // already settled keep their status, and a booking seated between call
    // and resume (staff undo, walk-in on the cancelled trip) joins the list.
    const active = await tx
      .select({ bookingId: bookings.id, personId: bookings.personId })
      .from(bookings)
      .where(
        and(eq(bookings.tripId, input.tripId), eq(bookings.shopId, input.shopId), seatNotCancelled),
      );
    if (active.length > 0) {
      for (const row of active) {
        await releasePackageCoverageForBooking(tx, input.shopId, row.bookingId);
      }
      await tx
        .insert(tripBlowoutDivers)
        .values(
          active.map((row) => ({
            shopId: input.shopId,
            blowoutId: callId,
            bookingId: row.bookingId,
            personId: row.personId,
          })),
        )
        .onConflictDoNothing({ target: tripBlowoutDivers.bookingId });
    }

    return {
      ok: true as const,
      blowoutId,
      trip,
      cause,
      preferredAlternativeTripIds,
      sameCallTripIds,
      resumed: !freshCall,
    };
  });
}

/**
 * Phase two: work the pending rows. Everything here is resumable — no failure
 * past phase one can undo the cancellation or the record.
 *
 * `alsoCalled` names the sister departures a day call is canceling in the same
 * act, which no diver may be offered as an alternative. They are already
 * canceled by the time this runs (`callDayBlowout` sets every one up first),
 * so the scheduled-only candidate read drops them anyway; naming them is the
 * rule said where it is relied on, not a second guess at it.
 */
async function finishTripBlowout(
  db: AppDb,
  input: CallBlowoutInput,
  setup: BlowoutSetup,
  now: Date,
  alsoCalled: readonly string[] = [],
): Promise<CallBlowoutOutcome> {
  const summary = await sendPendingBlowoutMessages(db, {
    shopId: input.shopId,
    blowoutId: setup.blowoutId,
    trip: setup.trip,
    cause: setup.cause,
    preferredAlternativeTripIds: setup.preferredAlternativeTripIds,
    now,
    provider: input.provider,
    checkout: input.checkout,
    refunds: input.refunds,
    texts: input.texts,
    alsoCalled: [...new Set([...setup.sameCallTripIds, ...alsoCalled])],
  });

  const { total } = firstRow(
    await db
      .select({ total: count() })
      .from(tripBlowoutDivers)
      .where(eq(tripBlowoutDivers.blowoutId, setup.blowoutId)),
    "the count of stranded divers",
  );

  // The departure was just cancelled — the largest manifest change there is,
  // and the one a captain most needs off their phone rather than from a
  // colleague at the dock (ADR 20260804-manifest-web-push). After both phases,
  // so a device that refreshes on this signal reads a trip already marked
  // cancelled rather than one mid-cascade.
  await publishManifestEvent(db, input.shopId, input.tripId);

  return { ok: true, blowoutId: setup.blowoutId, resumed: setup.resumed, total, ...summary };
}

export type DayBlowoutInput = Omit<CallBlowoutInput, "tripId"> & { tripIds: readonly string[] };

/** One departure's answer inside a day call, in the order it was asked for. */
export type DayBlowoutResult = { tripId: string; outcome: CallBlowoutOutcome };

/**
 * **One weather call for several departures** (ADR 20261009-day-weather-call).
 *
 * Each departure goes through exactly the single-trip blow-out — its own
 * transaction, its own record, its own refunds and messages — so a day call
 * can never behave differently from five calls in a row. What it adds is the
 * order: **every departure is set up (canceled) before any message is
 * written**, so no diver on the 08:00 boat is offered the 10:30 one that the
 * same call is about to cancel. A departure that cannot be called (underway,
 * not this shop's) is answered for and the others go ahead.
 *
 * **Nothing set up is ever stranded** (security review M1): each departure's
 * setup and each one's send run in their own `try`, so one that throws is
 * answered `failed` and every departure that *was* canceled still has its
 * refunds and messages worked. A send that throws part-way leaves its rows
 * `pending`/`failed` for the cascade's own resume, which the day page shows.
 */
export async function callDayBlowout(
  db: AppDb,
  input: DayBlowoutInput,
): Promise<DayBlowoutResult[]> {
  const selected = parseBlowoutPreferences(input.preferredAlternativeTripIds ?? []);
  if (!selected)
    return input.tripIds.map((tripId) => ({
      tripId,
      outcome: { ok: false, reason: "invalid_alternatives" },
    }));
  const now = input.now ?? nowDate();
  const tripIds = [...new Set(input.tripIds)];
  const setups: { tripId: string; setup: Awaited<ReturnType<typeof setUpTripBlowout>> | null }[] =
    [];
  for (const tripId of tripIds) {
    try {
      setups.push({
        tripId,
        setup: await setUpTripBlowout(db, { ...input, tripId }, now, tripIds),
      });
    } catch (error) {
      log("blowout.day_setup_failed", "error", {
        tripId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      setups.push({ tripId, setup: null });
    }
  }
  const called = setups.flatMap((row) => (row.setup?.ok ? [row.tripId] : []));
  const results: DayBlowoutResult[] = [];
  for (const { tripId, setup } of setups) {
    if (!setup) {
      results.push({ tripId, outcome: { ok: false, reason: "failed" } });
      continue;
    }
    if (!setup.ok) {
      results.push({ tripId, outcome: setup });
      continue;
    }
    try {
      results.push({
        tripId,
        outcome: await finishTripBlowout(db, { ...input, tripId }, setup, now, tripIds),
      });
    } catch (error) {
      // Canceled and recorded; its unsent rows are the cascade's to resume.
      log("blowout.day_finish_failed", "error", {
        tripId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      results.push({
        tripId,
        outcome: {
          ok: true,
          blowoutId: setup.blowoutId,
          resumed: setup.resumed,
          total: 0,
          sent: 0,
          queued: 0,
          failed: 0,
          noEmail: 0,
          texted: 0,
        },
      });
    }
  }
  // The crews of every boat called off hear it now, in one message each.
  await flushUrgentCrewNotices(db, { shopId: input.shopId, tripIds: called, now });
  return results;
}

export type SendSummary = {
  sent: number;
  queued: number;
  failed: number;
  noEmail: number;
  texted: number;
};

/**
 * Walk this blow-out's `pending` rows and send each diver their one message.
 * Per-row failures are contained: an exception settles nothing (the row stays
 * `pending` for the next resume) and never stops the rest of the roster.
 */
// length-ok: over the limit when the rule was set
async function sendPendingBlowoutMessages(
  db: AppDb,
  input: {
    shopId: string;
    blowoutId: string;
    trip: typeof tripsWithDeleted.$inferSelect;
    cause: BlowoutCause;
    preferredAlternativeTripIds: readonly string[];
    now: Date;
    provider?: NotificationProvider;
    checkout?: CheckoutProvider;
    refunds?: BlowoutRefundMode;
    texts?: DepartureCallChannels;
    /** Sister departures canceled by the same day call; never offered. */
    alsoCalled?: readonly string[];
  },
): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, queued: 0, failed: 0, noEmail: 0, texted: 0 };
  const pending = await db
    .select({
      diver: tripBlowoutDivers,
      person: bookingRecipient(peopleWithRemoved),
      booking: bookings,
    })
    .from(tripBlowoutDivers)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripBlowoutDivers.personId),
    )
    .innerJoin(bookings, eq(bookings.id, tripBlowoutDivers.bookingId))
    .where(
      and(
        eq(tripBlowoutDivers.blowoutId, input.blowoutId),
        eq(tripBlowoutDivers.shopId, input.shopId),
        eq(tripBlowoutDivers.messageStatus, "pending"),
      ),
    );
  if (pending.length === 0) return summary;

  const [shop] = await db.select().from(shops).where(eq(shops.id, input.shopId)).limit(1);
  const origin = publicAppUrl();
  if (!shop || !origin) {
    // No shop row (impossible in practice) or no public origin to build
    // booking links from: nothing can be sent, and marking rows failed would
    // hide that this is a configuration problem, not a delivery one. Leave
    // everything pending for a resume once APP_HOST is set.
    summary.failed = pending.length;
    return summary;
  }
  // The "wake me" message (notifications-01): an email is not read before the
  // drive to the dock, so every diver with a phone is texted too, emailed or not.
  const text = await departureCallTexter(db, shop, input.trip.id, "blowout", input.texts);
  const scheduleUrl = new URL(publicSchedulePath(shop.slug), `${origin}/`).toString();

  for (const row of pending) {
    // Claim the row before doing anything with it: pending → sending,
    // conditionally. A concurrent second call ("did you call it?" — "I'll
    // call it") selects the same pending rows, but only one caller wins each
    // claim, so no diver's message is ever handed to the provider twice by
    // two live passes.
    const [claimed] = await db
      .update(tripBlowoutDivers)
      .set({ messageStatus: "sending" })
      .where(
        and(eq(tripBlowoutDivers.id, row.diver.id), eq(tripBlowoutDivers.messageStatus, "pending")),
      )
      .returning({ id: tripBlowoutDivers.id });
    if (!claimed) continue;
    try {
      // Money first, then the message that describes it. Inside the claim, so
      // one diver is refunded once; a booking already `refunded` reads back as
      // `unpaid` and no second reversal is attempted, which is what makes a
      // resume safe (ADR 20260813-shop-cancellation-refunds-itself).
      const refund =
        input.refunds === "queue"
          ? await queueBookingRefundOnShopCancellation(db, {
              shopId: input.shopId,
              bookingId: row.diver.bookingId,
            })
          : await refundBookingOnShopCancellation(
              db,
              { shopId: input.shopId, bookingId: row.diver.bookingId },
              input.checkout,
            );
      // The diver's other active seats — never offer a boat they're already on.
      const activeSeats = await freshEachTurn(
        db
          .select({ tripId: bookings.tripId })
          .from(bookings)
          .where(
            and(
              eq(bookings.shopId, input.shopId),
              eq(bookings.personId, row.diver.personId),
              seatNotCancelled,
            ),
          ),
      );
      const [evidence, courseSeats] = await queryAll(db, [
        // The same rows the booking gate reads.
        () => readCertificationEvidence(db, input.shopId, row.diver.personId),
        () => listCourseSeatsInTraining(db, input.shopId, [row.diver.personId]),
      ]);
      const offers = await currentBlowoutOffers(db, {
        shopId: input.shopId,
        tripId: input.trip.id,
        now: input.now,
        preferredTripIds: input.preferredAlternativeTripIds,
        alsoCalled: input.alsoCalled ?? [],
        diver: {
          evidence,
          identityUnconfirmed: row.booking.identityUnconfirmedAt !== null,
          bookedTripIds: activeSeats.map((seat) => seat.tripId),
          participantType: row.booking.participantType,
          courseSeats,
        },
      });
      const offeredTripIds = offers.map((offer) => offer.id);

      const locale = recipientLocale(row.person.locale, shop.defaultLocale);
      await textBlowoutSeat(db, text, summary, {
        shopId: input.shopId,
        blowoutDiverId: row.diver.id,
        phone: row.person.phone,
        locale,
        trip: input.trip,
        url: scheduleUrl,
        money: departureCallMoney(refund),
        now: input.now,
      });
      if (!row.person.email) {
        await db
          .update(tripBlowoutDivers)
          .set({ messageStatus: "no_email", offeredTripIds })
          .where(eq(tripBlowoutDivers.id, row.diver.id));
        summary.noEmail += 1;
        continue;
      }

      const notification: Notification = {
        kind: "trip_blowout",
        blowoutDiverId: row.diver.id,
        bookingId: row.diver.bookingId,
        shopId: input.shopId,
        to: row.person.email,
        // The diver reads this, so their own recorded locale outranks the
        // shop's default (docs ADR 20260731-per-person-notification-locale).
        locale,
        diverName: row.person.fullName,
        shopName: shop.name,
        tripTitle: input.trip.title,
        startsAt: input.trip.startsAt,
        timezone: shop.timezone,
        cause: input.cause,
        paymentStory: shopCancellationPaymentStory(refund),
        alternatives: offers.map((offer) => ({
          title: offer.title,
          startsAt: offer.startsAt,
          bookingUrl: new URL(publicTripPath(shop.slug, offer.id), `${origin}/`).toString(),
        })),
        scheduleUrl,
      };

      const delivery = await sendAndRecordNotification(db, notification, {
        provider: input.provider,
      });
      // How each outcome settles the row: `sent` is done; a retryable failure
      // is `queued` — the durable retry queue owns it now, and a resume must
      // not race it with a second direct send; anything else is `failed`,
      // which a resume retries.
      const messageStatus: BlowoutMessageStatus =
        delivery.status === "sent"
          ? "sent"
          : delivery.status === "failed" && delivery.retryable
            ? "queued"
            : "failed";
      await db
        .update(tripBlowoutDivers)
        .set({
          messageStatus,
          offeredTripIds,
          notifiedAt: delivery.status === "sent" ? input.now : null,
        })
        .where(eq(tripBlowoutDivers.id, row.diver.id));
      if (messageStatus === "sent") summary.sent += 1;
      else if (messageStatus === "queued") summary.queued += 1;
      else summary.failed += 1;
    } catch (error) {
      // Settle the claimed row as failed so the surface shows it honestly and
      // "Retry unsent messages" picks it up. If even this write fails the row
      // stays `sending`, which resume also reclaims.
      log("blowout.message_failed", "error", {
        blowoutDiverId: row.diver.id,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      try {
        await db
          .update(tripBlowoutDivers)
          .set({ messageStatus: "failed" })
          .where(eq(tripBlowoutDivers.id, row.diver.id));
      } catch {
        // Leave it `sending`; resume reclaims it.
      }
      summary.failed += 1;
    }
  }
  return summary;
}

/**
 * Retry the rows a previous pass left `failed` — and reclaim `sending` rows a
 * *crashed* pass abandoned mid-claim — by flipping them back to `pending`,
 * then walking the pending set as usual. Never touches `sent` or `queued`
 * rows. This is the staff "resend" affordance on the cascade surface; the
 * `sending` reclaim makes a crash-abandoned diver reachable again at the cost
 * of an at-most-once-per-retry duplicate if the crashed pass had in fact
 * handed the message to the provider before dying — a duplicate informational
 * email, weighed against a diver never told their trip was cancelled.
 */
export async function resumeTripBlowout(
  db: AppDb,
  input: CallBlowoutInput,
): Promise<CallBlowoutOutcome> {
  await db
    .update(tripBlowoutDivers)
    .set({ messageStatus: "pending" })
    .where(
      and(
        eq(tripBlowoutDivers.shopId, input.shopId),
        inArray(tripBlowoutDivers.messageStatus, ["failed", "sending"]),
        inArray(
          tripBlowoutDivers.blowoutId,
          db
            .select({ id: tripBlowouts.id })
            .from(tripBlowouts)
            .where(
              and(eq(tripBlowouts.tripId, input.tripId), eq(tripBlowouts.shopId, input.shopId)),
            ),
        ),
      ),
    );
  return callTripBlowout(db, input);
}
