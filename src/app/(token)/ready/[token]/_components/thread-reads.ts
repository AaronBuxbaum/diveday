import type { AppDb } from "@/db/client";
import { packageDivesForBooking } from "@/db/money/dive-packages";
import { readPlannedFlySafe, readUnconfirmedFlySafe } from "@/db/safety/fly-safe-plan";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { getCourseFormsForBooking } from "@/db/training/course-forms-enrollment";
import { listTripChangeEvents } from "@/db/trips/trip-change-events";
import { getTripWithBookedOnce, listTripDives } from "@/db/trips/trips";
import { type ReadyThreadData, seatOwnerFacts } from "@/features/boarding/ready-page";
import { diverCrewWithAway } from "@/features/crew-and-boats/crew-away-diver";
import { latestTripStage } from "@/features/trips/trip-stages";
import { resolvePaymentReceipt } from "./payment-receipt";
import type { ReadyActionReads } from "./ready-date-actions";

/**
 * **The thread's one wave before the dive**: everything under the masthead,
 * read together because each needs only the verified booking, shop and person.
 * The page awaits this and the render-cost test replays it, so the budget
 * measures what the page sends.
 */
export async function readReadyThread(
  db: AppDb,
  input: {
    data: ReadyThreadData;
    bookingId: string;
    partyClaimsPromise: ReadyActionReads["partyClaimsPromise"];
    /** Straight off Stripe's hosted page, when the webhook may still be in flight. */
    paymentMayBeInFlight: boolean;
    delivered: boolean;
  },
) {
  const { data, bookingId } = input;
  const { shop, detail } = data;
  const live = data.kind === "live" ? data : null;
  const personId = seatOwnerFacts(data)?.personId ?? null;
  const [
    partySeatClaims,
    [fullShop, fullTrip, tripDives, changeEvents, publicCrew, boatStage],
    paymentReceipt,
    courseForms,
    packageDives,
    flySafePlan,
  ] = await Promise.all([
    input.partyClaimsPromise,
    Promise.all([
      getShopBySlug(db, shop.slug),
      getTripWithBookedOnce(db, shop.id, data.trip.id),
      listTripDives(db, shop.id, data.trip.id),
      listTripChangeEvents(db, shop.id, data.trip.id, data.bookingCreatedAt),
      diverCrewWithAway(db, shop.id, detail.trip, detail.shop.timezone),
      latestTripStage(db, shop.id, data.trip.id),
    ]),
    resolvePaymentReceipt(db, {
      shopId: shop.id,
      bookingId,
      returnedFromCheckout: input.paymentMayBeInFlight,
      fullPriceCents: data.trip.seatPriceCents,
      maySeeCreditBalance: input.delivered && live !== null,
      loaded: {
        payment: data.payment,
        depositBalanceCents: data.depositBalanceCents,
        payableBalanceCents: live?.payableBalanceCents ?? null,
      },
    }),
    live?.asksCourseForms ? getCourseFormsForBooking(db, shop.id, bookingId) : null,
    packageDivesForBooking(db, {
      shopId: shop.id,
      personId,
      bookingId,
      timeZone: detail.shop.timezone,
    }),
    personId
      ? readPlannedFlySafe(db, { ...data, person: { id: personId } })
      : readUnconfirmedFlySafe(db, data),
  ]);
  return {
    partySeatClaims,
    fullShop,
    fullTrip,
    tripDives,
    changeEvents,
    publicCrew,
    boatStage,
    paymentReceipt,
    courseForms,
    packageDives,
    flySafePlan,
  };
}
