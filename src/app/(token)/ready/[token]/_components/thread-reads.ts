import type { AppDb } from "@/db/client";
import { packageDivesForBooking } from "@/db/money/dive-packages";
import { readPlannedFlySafe } from "@/db/safety/fly-safe-plan";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { getCourseFormsForBooking } from "@/db/training/course-forms";
import { listTripChangeEvents } from "@/db/trips/trip-change-events";
import { getTripWithBookedOnce, listTripDives } from "@/db/trips/trips";
import type { getReadyPageData } from "@/features/boarding/ready";
import { diverCrewWithAway } from "@/features/crew-and-boats/crew-away-diver";
import { latestTripStage } from "@/features/trips/trip-stages";
import { resolvePaymentReceipt } from "./payment-receipt";
import type { ReadyActionReads } from "./ready-date-actions";

type ReadyData = NonNullable<Awaited<ReturnType<typeof getReadyPageData>>>;

/**
 * **The thread's one wave before the dive**: everything under the masthead,
 * read together because each needs only the verified booking, shop and person.
 * The page awaits this and the render-cost test replays it, so the budget
 * measures what the page sends.
 *
 * The trip reads are scoped by `shop.id`, which the capability already
 * resolved, so none waits on the shop row `PackingSection` needs. The party
 * claims are the durable readiness link's answer to "who still hasn't claimed?";
 * the query walks only seats this booking leads.
 */
export async function readReadyThread(
  db: AppDb,
  input: {
    data: ReadyData;
    bookingId: string;
    partyClaimsPromise: ReadyActionReads["partyClaimsPromise"];
    /** Straight off Stripe's hosted page, when the webhook may still be in flight. */
    paymentMayBeInFlight: boolean;
    delivered: boolean;
  },
) {
  const { data, bookingId } = input;
  const { shop, detail } = data;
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
      // The crew who agreed to be named, each marked away on this departure's days.
      diverCrewWithAway(db, shop.id, detail.trip, detail.shop.timezone),
      // Read whatever its age; `liveStageOf` decides whether it still speaks
      // (ADR 20260904-reef-all-the-way-down).
      latestTripStage(db, shop.id, data.trip.id),
    ]),
    resolvePaymentReceipt(
      db,
      shop.id,
      bookingId,
      input.paymentMayBeInFlight,
      data.trip.seatPriceCents,
      input.delivered && !data.identityHeld,
    ),
    // Asked whatever `COURSE_FORMS_BLOCK_BOARDING` says: warn-only raises no blocker.
    data.asksCourseForms ? getCourseFormsForBooking(db, shop.id, bookingId) : null,
    packageDivesForBooking(db, { shopId: shop.id, personId: data.person.id, bookingId }),
    readPlannedFlySafe(db, data),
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
