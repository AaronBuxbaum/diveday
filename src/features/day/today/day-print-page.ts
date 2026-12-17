import type { AppDb } from "@/db/client";
import { listShopDayDepartures } from "@/db/trips/trips";
import type { TripPrepShop } from "@/features/trips/trip-prep";
import { readDayLoadOut } from "./closeout-reader";

/** The departures of the shop day `at` falls in, and that day's load-out. */
export async function getDayPrintPage(db: AppDb, shop: TripPrepShop, at: Date, now: Date) {
  const [departures, loadOut] = await Promise.all([
    listShopDayDepartures(db, shop.id, shop.timezone, at),
    readDayLoadOut(db, shop, at, now),
  ]);
  return { departures, loadOut };
}
