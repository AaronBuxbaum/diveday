import { tripsPersonReadsMedicalAlertsOn } from "@/db/accounts/authz";
import { touchCapability } from "@/db/accounts/capabilities";
import { diveDaysBeforeEach } from "@/db/after-the-dive/executed-dives";
import { claimAllClearText } from "@/db/boarding/incident-alert-recipients";
import { keepingSeatGeneration } from "@/db/boarding/offline-generation";
import { tripAdmissionsFor } from "@/db/bookings/bookings/course-seats";
import { partFromEarlierParty } from "@/db/bookings/held-party";
import { departureOpenToDiver, departuresOpenToDivers } from "@/db/bookings/open-departures";
import { listGearAssignmentsOnTrips, listTripGearAssignments } from "@/db/gear/gear-availability";
import { settleHeldSend } from "@/db/messages/held-sends";
import { sendAndRecordNotification } from "@/db/messages/notifications/delivery";
import { sendNotification, sendNotificationBatch } from "@/db/messages/notifications/send";
import {
  capRefundsToSeats,
  countRefundToSeat,
  heldForSeatByCheckout,
  shareNotReturnedToSeat,
} from "@/db/money/checkout-shares";
import {
  depositBalanceOf,
  depositBalancesFor,
  startBalanceCheckout,
} from "@/db/money/checkouts/balance";
import { diveCoveringTheDay } from "@/db/money/dive-packages";
import {
  giveBackEmptiedCheckout,
  spendParkedRefund,
  takeParkedRefundOffSeat,
} from "@/db/money/parked-refunds";
import {
  claimBookingsForCheckout,
  releaseBookingCheckoutClaim,
} from "@/db/money/payment-operations";
import { setSeatSource } from "@/db/money/payments";
import { takeOffWhatCameBack } from "@/db/money/refunds/repeated-refund";
import { seatHeldFromCheckout, seatsHeldFromCheckouts } from "@/db/money/seat-checkouts";
import { heldForExtrasAlone, receiptsPayOnlyExtras, seatFareCovered } from "@/db/money/seat-fare";
import { takeRefundOffSeat } from "@/db/money/seat-give-back";
import { handedBackBeforeReopening } from "@/db/money/seat-sources";
import { resolveMediaDeletion } from "@/db/platform/media-deletions";
import { staffRemovedSeat } from "@/db/platform/operations";
import { readUnconfirmedFlySafe } from "@/db/safety/fly-safe-plan";
import { recordPaperCourseForm, writePaperCourseForm } from "@/db/training/course-forms-sign";
import { markableTrainingDivesFor } from "@/db/training/training-mark-resolve";
import { backOnOffer, holdBackOnNotice, sendBackOnNotices } from "@/db/trips/back-on-notices";
import { textBlowoutSeat } from "@/db/trips/blowout-texts";
import type { DepartureCallTexter } from "@/db/trips/departure-call-texts";
import { hullRefusal, recordBoatSwap } from "@/db/trips/trip-definition-edit";
import { applyTripCrewChange } from "@/db/trips/trips-crew";
import { swapTripCrew } from "@/db/trips/trips-crew-swap";
import { refusalHoldsSend } from "@/db/waivers/waivers-requests";
import type { Notification } from "@/lib/messages/notifications/kinds";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { instance, text } from "@/test/narrow";
import { CARDS_HAND_FILLED } from "./hand-filled-cards";
import { STAFF_HAND_FILLED } from "./hand-filled-staff";
import { WAIVER_RECORDS_HAND_FILLED } from "./hand-filled-waivers";
import type { DatabaseFunction, HandFill, Perspective } from "./plan";

/**
 * **Functions the sweep calls with arguments written by hand.**
 *
 * Discovery reads a parameter's fields from its type. A type inferred from a
 * schema (`z.infer<typeof notificationSchema>`) has no fields to read, and a
 * sender handed in as a function has no value to fill, so the functions below
 * would otherwise sit unswept. Each entry builds one real
 * call as the given caller: the caller's shop, and shop A's ids from the
 * fixture (`perspective.values`), keyed by the function it calls.
 *
 * Keep this short. A function whose type can be read belongs to discovery; add
 * one here only when its parameter type cannot be read from source.
 */

/** A booking confirmation from the caller's shop about shop A's booking, to shop A's diver. */
function confirmation(perspective: Perspective): Notification {
  const { values } = perspective;
  const now = instance(values.now, Date);
  return {
    kind: "booking_confirmation",
    bookingId: text(values.bookingId),
    shopId: perspective.shop.id,
    to: text(values.email),
    locale: "en-US",
    diverName: "Swept",
    shopName: "Swept",
    tripTitle: "Swept",
    startsAt: now,
    endsAt: now,
    timezone: text(values.timeZone),
  };
}

/** A texter that always delivers, so a blow-out text reaches every write it can make. */
const textDelivered: DepartureCallTexter = async () => ({
  channel: "sms",
  delivery: { status: "sent", providerMessageId: "SMswept" },
});

/** The caller's shop texting shop A's blow-out seat. */
function blowoutSeat(perspective: Perspective): unknown[] {
  const { values } = perspective;
  const now = instance(values.now, Date);
  const summary = { sent: 0, queued: 0, failed: 0, noEmail: 0, texted: 0 };
  return [
    textDelivered,
    summary,
    {
      shopId: perspective.shop.id,
      blowoutDiverId: text(values.blowoutDiverId),
      phone: text(values.phone),
      locale: "en-US",
      trip: { title: "Swept", startsAt: now },
      url: "https://example.com/swept",
      money: "none",
      now,
    },
  ];
}

const YEAR_BACK_IN_DAYS = 365;

function daysAcrossAYear({ shop, values }: Perspective): unknown[] {
  const seats = Array.from({ length: YEAR_BACK_IN_DAYS }, (_, day) => ({
    personId: values.personId,
    startsAt: new Date(nowMs() - day * DAY_MS),
  }));
  return [shop.id, seats, values.timeZone];
}

function paperCourseForm(perspective: Perspective): unknown[] {
  const { values } = perspective;
  return [
    {
      shopId: perspective.shop.id,
      bookingId: values.bookingId,
      formId: values.formId,
      recordedByPersonId: values.recordedByPersonId,
      paperCopyConfirmed: true,
    },
  ];
}

function boatTripBefore({ values }: Perspective) {
  return { boatId: values.boatId, diveMode: "boat", startsAt: values.startsAt };
}

export const HAND_FILLED: ReadonlyMap<unknown, HandFill> = new Map<DatabaseFunction, HandFill>([
  [sendNotification, (perspective) => [confirmation(perspective)]],
  [sendNotificationBatch, (perspective) => [[confirmation(perspective)]]],
  [sendAndRecordNotification, (perspective) => [confirmation(perspective)]],
  [textBlowoutSeat, blowoutSeat],
  [backOnOffer, (p) => [p.shop.id, p.values.backOnTripId]],
  [
    holdBackOnNotice,
    (p) => [{ shopId: p.shop.id, tripId: p.values.backOnTripId, actorPersonId: null }],
  ],
  [
    sendBackOnNotices,
    (p) => [
      p.shop.id,
      {
        kind: "back_on_notice",
        tripId: p.values.backOnTripId,
        backOnAt: instance(p.values.now, Date).toISOString(),
      },
    ],
  ],
  [
    claimAllClearText,
    (p) => [{ id: p.values.reportId, shopId: p.shop.id }, p.values.targetOwnerId],
  ],
  [diveDaysBeforeEach, daysAcrossAYear],
  [tripAdmissionsFor, (p) => [p.shop.id, p.values.seatsBelowLevel]],
  [markableTrainingDivesFor, (p) => [p.shop.id, p.values.studentsNearFunDives]],
  [listTripGearAssignments, (p) => [p.shop.id, p.values.gearTripId]],
  [listGearAssignmentsOnTrips, (p) => [p.shop.id, [p.values.gearTripId]]],
  [
    departuresOpenToDivers,
    (p) => [
      {
        shopId: p.shop.id,
        tripIds: [p.values.tripId],
        personIds: [p.values.targetOwnerId],
        now: new Date(0),
      },
    ],
  ],
  [
    departureOpenToDiver,
    (p) => [
      {
        shopId: p.shop.id,
        tripId: p.values.tripId,
        personId: p.values.targetOwnerId,
        now: new Date(0),
      },
    ],
  ],
  [partFromEarlierParty, (p) => [p.shop.id, [p.values.reopenedLeadBookingId]]],
  [
    readUnconfirmedFlySafe,
    (p) => [
      {
        shop: p.shop,
        participantType: "diver",
        detail: {
          shop: { timezone: p.values.timeZone },
          trip: { id: p.values.tripId, startsAt: p.values.startsAt },
        },
      },
    ],
  ],
  [recordPaperCourseForm, paperCourseForm],
  [writePaperCourseForm, paperCourseForm],
  [
    applyTripCrewChange,
    (p) => [
      p.shop.id,
      p.values.tripId,
      { operation: "assign", personId: p.values.actorPersonId, tripRole: "crew" },
    ],
  ],
  [
    swapTripCrew,
    (p) => [
      p.shop.id,
      {
        tripId: p.values.tripId,
        onPersonId: p.values.actorPersonId,
        offPersonId: p.values.personId,
      },
    ],
  ],
  [
    hullRefusal,
    (p) => [p.shop.id, boatTripBefore(p), { boatId: p.values.boatId, capacity: 100_000 }],
  ],
  [
    recordBoatSwap,
    (p) => [
      {
        shopId: p.shop.id,
        tripId: p.values.tripId,
        before: boatTripBefore(p),
        toBoatId: null,
        toBoatName: null,
        actorPersonId: p.values.actorPersonId,
        changedAt: p.values.now,
      },
    ],
  ],
  [depositBalanceOf, (p) => [p.shop.id, p.values.depositBookingId]],
  [depositBalancesFor, (p) => [p.shop.id, [p.values.depositBookingId]]],
  [
    tripsPersonReadsMedicalAlertsOn,
    (p) => [{ shopId: p.shop.id, personId: p.values.targetOwnerId, tripIds: [p.values.tripId] }],
  ],
  [
    startBalanceCheckout,
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.depositBookingId,
        customerEmail: p.values.email,
        successUrl: "https://example.com/swept",
        cancelUrl: "https://example.com/swept",
        describeLine: () => "Swept",
      },
    ],
  ],
  [heldForExtrasAlone, (p) => [{ shopId: p.shop.id, bookingId: p.values.gearOnlyBookingId }]],
  [diveCoveringTheDay, (p) => [p.shop.id, p.values.handedBackBookingId]],
  [receiptsPayOnlyExtras, (p) => [{ shopId: p.shop.id, bookingId: p.values.gearOnlyBookingId }]],
  [staffRemovedSeat, (p) => [{ shopId: p.shop.id, bookingId: p.values.emptiedBookingId }]],
  [
    takeRefundOffSeat,
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.emptiedBookingId,
        from: { checkoutId: p.values.emptiedCheckoutId },
        cents: 1,
        operation: "stripe_dashboard_refund",
      },
    ],
  ],
  [
    seatFareCovered,
    (p) => [{ shopId: p.shop.id, bookingId: p.values.depositBookingId, seat: null }],
  ],
  [
    heldForSeatByCheckout,
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.checkoutBookingId,
        checkoutId: p.values.checkoutId,
      },
    ],
  ],
  [
    shareNotReturnedToSeat,
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.checkoutBookingId,
        checkoutId: p.values.checkoutId,
      },
    ],
  ],
  [
    countRefundToSeat,
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.checkoutBookingId,
        checkoutId: p.values.checkoutId,
      },
      100,
    ],
  ],
  [capRefundsToSeats, (p) => [{ shopId: p.shop.id, id: p.values.checkoutId }, 0]],
  [
    giveBackEmptiedCheckout,
    (p) => [
      p.shop.id,
      { id: p.values.checkoutId, stripeSessionId: "cs_swept" },
      [{ bookingId: p.values.checkoutBookingId }, { bookingId: p.values.depositBookingId }],
      [],
    ],
  ],
  [
    seatHeldFromCheckout,
    (p) => [
      p.shop.id,
      p.values.checkoutBookingId,
      { id: p.values.checkoutId, stripeSessionId: "cs_swept" },
    ],
  ],
  [
    seatsHeldFromCheckouts,
    (p) => [
      p.shop.id,
      [
        {
          bookingId: p.values.checkoutBookingId,
          checkout: { id: p.values.checkoutId, stripeSessionId: "cs_swept" },
        },
      ],
    ],
  ],
  [
    setSeatSource,
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.depositBookingId,
        status: "paid",
        amountCents: 100,
        currency: "usd",
        source: { from: "hand" },
      },
    ],
  ],
  [
    takeParkedRefundOffSeat,
    (p) => [
      { shopId: p.shop.id, bookingId: p.values.emptiedBookingId },
      { id: p.values.emptiedCheckoutId, stripeSessionId: "cs_swept_emptied" },
      { id: p.values.parkedRefundId, amountCents: 1 },
    ],
  ],
  [spendParkedRefund, (p) => [p.shop.id, { id: p.values.parkedRefundId, amountCents: 1 }, 1]],
  [touchCapability, (p) => [{ shopId: p.shop.id, id: p.values.calendarFeedId }]],
  [
    resolveMediaDeletion,
    (p) => [{ shopId: p.shop.id, id: p.values.mediaDeletionId }, { status: "succeeded" }],
  ],
  [
    claimBookingsForCheckout,
    (p) => [
      {
        shopId: p.shop.id,
        bookingIds: [p.values.checkoutBookingId],
        intentId: p.values.parkedRefundId,
      },
    ],
  ],
  [
    releaseBookingCheckoutClaim,
    (p) => [
      {
        shopId: p.shop.id,
        bookingIds: [p.values.emptiedBookingId],
        intentId: p.values.parkedRefundId,
      },
    ],
  ],
  [
    keepingSeatGeneration,
    (p) => [{ shopId: p.shop.id, bookingId: p.values.bookingId }, async () => p.shop.id],
  ],
  [settleHeldSend, (p) => [{ shopId: p.shop.id, id: p.values.claimedSendId }, "sent"]],
  [
    takeOffWhatCameBack,
    (p) => [
      {
        id: p.values.handedBackCheckoutId,
        shopId: p.shop.id,
        bookingIds: [p.values.handedBackBookingId],
      },
      1,
    ],
  ],
  [
    handedBackBeforeReopening,
    (p) => [
      { shopId: p.shop.id, bookingId: p.values.handedBackBookingId },
      { checkoutId: p.values.handedBackCheckoutId },
    ],
  ],
  ...WAIVER_RECORDS_HAND_FILLED,
  ...CARDS_HAND_FILLED,
  ...STAFF_HAND_FILLED,
  [
    refusalHoldsSend,
    (p) => [{ shopId: p.shop.id, actorPersonId: null, personId: p.values.refusedPersonId }],
  ],
]);
