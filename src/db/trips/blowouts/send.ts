import { and, asc, eq, inArray } from "drizzle-orm";
import { bookingRecipient } from "@/db/bookings/booking-address";
import { readCertificationEvidence } from "@/db/certifications/certification-evidence";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import {
  queueBookingRefundOnShopCancellation,
  refundBookingOnShopCancellation,
  shopCancellationPaymentStory,
} from "@/db/money/refunds";
import { freshEachTurn, queryAll } from "@/db/platform/query-helpers";
import {
  type BlowoutCause,
  type BlowoutMessageStatus,
  bookings,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripBlowoutDivers,
  type tripsWithDeleted,
} from "@/db/schema";
import { listCourseSeatsInTraining } from "@/db/training/certifications-in-training";
import { currentBlowoutOffers } from "@/db/trips/blowout-alternatives";
import { textBlowoutSeat } from "@/db/trips/blowout-texts";
import { type DepartureCallChannels, departureCallTexter } from "@/db/trips/departure-call-texts";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  departureCallMoney,
  type Notification,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { log } from "@/lib/platform/log";
import { publicSchedulePath, publicTripPath } from "@/lib/public-site/public-routes";

/**
 * What happens to the money when a call-off cancels paid seats (H-20261013-call-off-queues-refunds).
 * `release` sends the card captures back at once; `queue` leaves them captured
 * for a refund holder to release, because the person who called it off may not
 * move money (`can(…, "refund")`, H-20260724-staff-role-reach). A system caller (the head-count sweep) is
 * never a person with a role and releases.
 */
export type BlowoutRefundMode = "release" | "queue";

export type SendSummary = {
  sent: number;
  queued: number;
  failed: number;
  noEmail: number;
  texted: number;
};

type PendingBlowoutInput = {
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
};

export function seatsStillOn(
  db: DbExecutor,
  { shopId, tripId }: { shopId: string; tripId: string },
) {
  return db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), eq(bookings.shopId, shopId), seatNotCancelled));
}

function pendingBlowoutDivers(db: AppDb, input: Pick<PendingBlowoutInput, "shopId" | "blowoutId">) {
  return db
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
    )
    .orderBy(asc(peopleWithRemoved.fullName), asc(tripBlowoutDivers.id));
}

async function offersForBlownOutSeat(
  db: AppDb,
  input: PendingBlowoutInput,
  row: Awaited<ReturnType<typeof pendingBlowoutDivers>>[number],
) {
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
  return currentBlowoutOffers(db, {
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
}

async function messageBlownOutSeat(
  db: AppDb,
  input: PendingBlowoutInput,
  via: {
    shop: typeof shops.$inferSelect;
    origin: string;
    scheduleUrl: string;
    text: Awaited<ReturnType<typeof departureCallTexter>>;
  },
  row: Awaited<ReturnType<typeof pendingBlowoutDivers>>[number],
  summary: SendSummary,
): Promise<void> {
  const { shop, origin, scheduleUrl, text } = via;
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
  if (refund.status === "not_owed") {
    await db
      .update(tripBlowoutDivers)
      .set({ messageStatus: "pending" })
      .where(eq(tripBlowoutDivers.id, row.diver.id));
    return;
  }
  const offers = await offersForBlownOutSeat(db, input, row);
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
    return;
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
}

/**
 * Walk this blow-out's `pending` rows and send each diver their one message.
 * Per-row failures are contained: an exception settles nothing (the row stays
 * `pending` for the next resume) and never stops the rest of the roster.
 */
export async function sendPendingBlowoutMessages(
  db: AppDb,
  input: PendingBlowoutInput,
): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, queued: 0, failed: 0, noEmail: 0, texted: 0 };
  const pending = await pendingBlowoutDivers(db, input);
  if (pending.length === 0) return summary;

  const [shop] = await db.select().from(shops).where(eq(shops.id, input.shopId)).limit(1);
  const origin = publicAppUrl();
  if (!shop) {
    // No shop row, impossible in practice: everything stays pending.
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
        and(
          eq(tripBlowoutDivers.id, row.diver.id),
          eq(tripBlowoutDivers.messageStatus, "pending"),
          inArray(
            tripBlowoutDivers.bookingId,
            seatsStillOn(db, { shopId: input.shopId, tripId: input.trip.id }),
          ),
        ),
      )
      .returning({ id: tripBlowoutDivers.id });
    if (!claimed) continue;
    try {
      await messageBlownOutSeat(db, input, { shop, origin, scheduleUrl, text }, row, summary);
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
