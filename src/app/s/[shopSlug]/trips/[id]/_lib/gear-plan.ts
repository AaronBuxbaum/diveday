import { groupHoldDeadline } from "@/lib/bookings/group-holds";
import { isDiver, type ParticipantType, rentsKind } from "@/lib/bookings/participant-types";
import {
  type CourseIncludedGear,
  checkoutRentableItems,
  hasAnyRentalPricing,
  nitroxAvailableOn,
  type RentableItemKind,
  type RentalPricing,
  withOneSuit,
} from "@/lib/gear/rentals";

export type GearSelection = { rentedKinds: RentableItemKind[]; wantsNitrox: boolean };

/**
 * What a booking holds and rents at checkout, re-derived from the shop and the departure rather
 * than trusted from the form (ADR 20260801-checkout-upsells-rental-gear). The gear step runs only
 * when checkout will run and the shop prices rental gear online; a group hold takes its place.
 * A box the form never drew (gear on a course whose fee includes it, nitrox the shop or course
 * cannot fill, a fill on a non-diver's seat) buys nothing when a hand-built post sends it.
 */
export function gearPlan({
  shop,
  trip,
  partySize,
  partyTypes,
  fields,
  payAtBooking,
  now,
}: {
  shop: { rentalPricing: RentalPricing; rentalItems: readonly string[] };
  trip: {
    startsAt: Date;
    plannedDives?: number | null;
    course?: (CourseIncludedGear & { nitroxCompatible: boolean }) | null;
  } | null;
  partySize: number;
  partyTypes: readonly (ParticipantType | undefined)[];
  fields: Readonly<Record<string, unknown>>;
  payAtBooking: boolean;
  now: Date;
}) {
  const groupHold = fields.groupHold === "on" && partySize > 1 && payAtBooking;
  const holdUntil = groupHold && trip ? groupHoldDeadline(now, trip.startsAt) : null;
  const offersGearAtCheckout =
    !groupHold && payAtBooking && hasAnyRentalPricing(shop.rentalPricing);
  const offeredGearItems = checkoutRentableItems(shop.rentalItems, trip?.course);
  const rentsAtCheckout = offersGearAtCheckout && offeredGearItems.length > 0;
  const nitroxOfferedAtCheckout = nitroxAvailableOn(shop.rentalItems, trip?.course);
  const gearSelections: GearSelection[] = [];
  if (offersGearAtCheckout && (offeredGearItems.length > 0 || nitroxOfferedAtCheckout)) {
    for (let index = 0; index < partySize; index++) {
      gearSelections.push({
        // One suit, as `recordRentalFit` holds it, so a post that ticks both is charged for
        // the suit that gets packed (H-20260916-rental-fit-describe-shop).
        rentedKinds: withOneSuit(
          offeredGearItems
            .filter((item) => rentsKind(partyTypes[index], item.kind))
            .filter((item) => fields[`gear-${index}-${item.name}`] === "on")
            .map((item) => item.kind),
        ),
        wantsNitrox:
          isDiver(partyTypes[index]) &&
          nitroxOfferedAtCheckout &&
          fields[`nitrox-${index}`] === "on",
      });
    }
  }
  return {
    groupHold,
    holdUntil,
    offersGearAtCheckout,
    offeredGearItems,
    rentsAtCheckout,
    nitroxOfferedAtCheckout,
    gearSelections,
    plannedDives: trip?.plannedDives ?? 2,
  };
}
