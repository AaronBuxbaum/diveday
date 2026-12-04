import type { AppDb } from "@/db/client";
import { countDeparturesByTripLens, listTripLenses } from "@/features/trips/trip-lenses";

export { canPersonManageTripTags } from "@/db/accounts/authz";

/** The trip tags page's question in one call: every lens and its departure count. */
export async function getTripTagsPage(db: AppDb, shopId: string) {
  const [lenses, departures] = await Promise.all([
    listTripLenses(db, shopId),
    countDeparturesByTripLens(db, shopId),
  ]);
  return { lenses, departures };
}
