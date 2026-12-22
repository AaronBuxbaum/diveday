import { openOwnTrip } from "@/features/accounts/diver-profile";
import { diverRoute } from "@/features/platform/diver-route";
import { isUuid } from "@/lib/platform/uuid";
import { publicProfilePath } from "@/lib/public-site/public-routes";

/**
 * A My profile trip row: the signed-in diver's own trip-prep page, or the recap of a day already
 * dived (`openOwnTrip`).
 */
export const GET = diverRoute<{ shopSlug: string; bookingId: string }>({
  run: async ({ params: { bookingId }, db, shop, diver, land }) => {
    const path = isUuid(bookingId)
      ? await openOwnTrip(db, { shopId: shop.id, personId: diver.personId, bookingId })
      : null;
    return land(path ?? publicProfilePath(shop.slug));
  },
});
