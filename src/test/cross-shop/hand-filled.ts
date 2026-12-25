import type { DepartureCallTexter } from "@/db/trips/departure-call-texts";
import type { Notification } from "@/lib/messages/notifications/kinds";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { instance, text } from "@/test/narrow";
import { CARDS_HAND_FILLED } from "./hand-filled-cards";
import { WAIVER_RECORDS_HAND_FILLED } from "./hand-filled-waivers";
import type { HandFill, Perspective } from "./plan";

/**
 * **Functions the sweep calls with arguments written by hand.**
 *
 * Discovery reads a parameter's fields from its type. A type inferred from a
 * schema (`z.infer<typeof notificationSchema>`) has no fields to read, and a
 * sender handed in as a function has no value to fill, so the functions below
 * would otherwise sit unswept. Each entry builds one real
 * call as the given caller: the caller's shop, and shop A's ids from the
 * fixture (`perspective.values`), exactly what a filled call carries.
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

export const HAND_FILLED: ReadonlyMap<string, HandFill> = new Map<string, HandFill>([
  ["messages/notifications/send.ts:sendNotification", (perspective) => [confirmation(perspective)]],
  [
    "messages/notifications/send.ts:sendNotificationBatch",
    (perspective) => [[confirmation(perspective)]],
  ],
  [
    "messages/notifications/delivery.ts:sendAndRecordNotification",
    (perspective) => [confirmation(perspective)],
  ],
  ["trips/blowout-texts.ts:textBlowoutSeat", blowoutSeat],
  ["trips/back-on-notices.ts:backOnOffer", (p) => [p.shop.id, p.values.backOnTripId]],
  [
    "trips/back-on-notices.ts:holdBackOnNotice",
    (p) => [{ shopId: p.shop.id, tripId: p.values.backOnTripId, actorPersonId: null }],
  ],
  [
    "trips/back-on-notices.ts:sendBackOnNotices",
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
    "boarding/incident-alert-recipients.ts:claimAllClearText",
    (p) => [{ id: p.values.reportId, shopId: p.shop.id }, p.values.targetOwnerId],
  ],
  ["after-the-dive/executed-dives.ts:diveDaysBeforeEach", daysAcrossAYear],
  [
    "bookings/bookings/course-seats.ts:tripAdmissionsFor",
    (p) => [p.shop.id, p.values.seatsBelowLevel],
  ],
  [
    "training/training-mark-resolve.ts:markableTrainingDivesFor",
    (p) => [p.shop.id, p.values.studentsNearFunDives],
  ],
  ["gear/gear-availability.ts:listTripGearAssignments", (p) => [p.shop.id, p.values.gearTripId]],
  [
    "gear/gear-availability.ts:listGearAssignmentsOnTrips",
    (p) => [p.shop.id, [p.values.gearTripId]],
  ],
  [
    "bookings/open-departures.ts:departuresOpenToDivers",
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
    "bookings/open-departures.ts:departureOpenToDiver",
    (p) => [
      {
        shopId: p.shop.id,
        tripId: p.values.tripId,
        personId: p.values.targetOwnerId,
        now: new Date(0),
      },
    ],
  ],
  [
    "bookings/held-party.ts:partFromEarlierParty",
    (p) => [p.shop.id, [p.values.reopenedLeadBookingId]],
  ],
  [
    "safety/fly-safe-plan.ts:readUnconfirmedFlySafe",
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
  ["training/course-forms.ts:recordPaperCourseForm", paperCourseForm],
  ["training/course-forms.ts:writePaperCourseForm", paperCourseForm],
  [
    "trips/trips-crew.ts:applyTripCrewChange",
    (p) => [
      p.shop.id,
      p.values.tripId,
      { operation: "assign", personId: p.values.actorPersonId, tripRole: "crew" },
    ],
  ],
  [
    "trips/trips-crew-swap.ts:swapTripCrew",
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
    "trips/trip-definition-edit.ts:hullRefusal",
    (p) => [p.shop.id, boatTripBefore(p), { boatId: p.values.boatId, capacity: 100_000 }],
  ],
  [
    "trips/trip-definition-edit.ts:recordBoatSwap",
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
  ["money/checkouts/balance.ts:depositBalanceOf", (p) => [p.shop.id, p.values.depositBookingId]],
  [
    "money/checkouts/balance.ts:depositBalancesFor",
    (p) => [p.shop.id, [p.values.depositBookingId]],
  ],
  [
    "accounts/authz.ts:tripsPersonReadsMedicalAlertsOn",
    (p) => [{ shopId: p.shop.id, personId: p.values.targetOwnerId, tripIds: [p.values.tripId] }],
  ],
  [
    "money/checkouts/balance.ts:startBalanceCheckout",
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
  [
    "money/seat-fare.ts:heldForExtrasAlone",
    (p) => [{ shopId: p.shop.id, bookingId: p.values.gearOnlyBookingId }],
  ],
  [
    "platform/operations.ts:staffRemovedSeat",
    (p) => [{ shopId: p.shop.id, bookingId: p.values.emptiedBookingId }],
  ],
  [
    "money/seat-give-back.ts:takeRefundOffSeat",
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
    "money/seat-fare.ts:seatFareCovered",
    (p) => [{ shopId: p.shop.id, bookingId: p.values.depositBookingId, seat: null }],
  ],
  [
    "money/checkout-shares.ts:heldForSeatByCheckout",
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.checkoutBookingId,
        checkoutId: p.values.checkoutId,
      },
    ],
  ],
  [
    "money/checkout-shares.ts:shareNotReturnedToSeat",
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.checkoutBookingId,
        checkoutId: p.values.checkoutId,
      },
    ],
  ],
  [
    "money/checkout-shares.ts:countRefundToSeat",
    (p) => [
      {
        shopId: p.shop.id,
        bookingId: p.values.checkoutBookingId,
        checkoutId: p.values.checkoutId,
      },
      100,
    ],
  ],
  [
    "money/checkout-shares.ts:capRefundsToSeats",
    (p) => [{ shopId: p.shop.id, id: p.values.checkoutId }, 0],
  ],
  [
    "money/parked-refunds.ts:giveBackEmptiedCheckout",
    (p) => [
      p.shop.id,
      { id: p.values.checkoutId, stripeSessionId: "cs_swept" },
      [{ bookingId: p.values.checkoutBookingId }, { bookingId: p.values.depositBookingId }],
      [],
    ],
  ],
  [
    "money/seat-checkouts.ts:seatHeldFromCheckout",
    (p) => [
      p.shop.id,
      p.values.checkoutBookingId,
      { id: p.values.checkoutId, stripeSessionId: "cs_swept" },
    ],
  ],
  [
    "money/seat-checkouts.ts:seatsHeldFromCheckouts",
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
    "money/payments.ts:setSeatSource",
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
    "money/parked-refunds.ts:takeParkedRefundOffSeat",
    (p) => [
      { shopId: p.shop.id, bookingId: p.values.emptiedBookingId },
      { id: p.values.emptiedCheckoutId, stripeSessionId: "cs_swept_emptied" },
      { id: p.values.parkedRefundId, amountCents: 1 },
    ],
  ],
  [
    "money/parked-refunds.ts:spendParkedRefund",
    (p) => [p.shop.id, { id: p.values.parkedRefundId, amountCents: 1 }, 1],
  ],
  [
    "money/refunds/repeated-refund.ts:takeOffWhatCameBack",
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
    "money/seat-sources.ts:handedBackBeforeReopening",
    (p) => [
      { shopId: p.shop.id, bookingId: p.values.handedBackBookingId },
      { checkoutId: p.values.handedBackCheckoutId },
    ],
  ],
  ...WAIVER_RECORDS_HAND_FILLED,
  ...CARDS_HAND_FILLED,
  [
    "waivers/waivers-requests.ts:refusalHoldsSend",
    (p) => [{ shopId: p.shop.id, actorPersonId: null, personId: p.values.refusedPersonId }],
  ],
]);
