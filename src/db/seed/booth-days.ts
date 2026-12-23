import { and, asc, eq, getViewSelectedFields, gt, inArray, isNull, lt } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings, diveSites, tripLenses, tripRequirements, trips } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { shopDayBounds, utcToWallTime } from "@/lib/time/zoned";
import { DEMO_SHOP_TIMEZONE } from "./clock";

export type Cohort = { id: string; fullName: string; level: string }[];

/** Whether the person holds a live seat on any departure overlapping the hours. */
export async function busy(
  db: DbExecutor,
  shopId: string,
  personId: string,
  window: { startsAt: Date; endsAt: Date },
): Promise<boolean> {
  const overlapping = db
    .select({ id: trips.id })
    .from(trips)
    .where(and(lt(trips.startsAt, window.endsAt), gt(trips.endsAt, window.startsAt)));
  const seats = await db.$count(
    bookings,
    and(
      eq(bookings.shopId, shopId),
      eq(bookings.personId, personId),
      seatNotCancelled,
      inArray(bookings.tripId, overlapping),
    ),
  );
  return seats > 0;
}

export async function firstFree(
  db: DbExecutor,
  {
    shopId,
    candidates,
    used,
    window,
    accept = () => true,
  }: {
    shopId: string;
    candidates: Cohort;
    used: Set<string>;
    window: { startsAt: Date; endsAt: Date };
    accept?: (diver: Cohort[number]) => boolean;
  },
): Promise<Cohort[number] | null> {
  for (const diver of candidates) {
    if (used.has(diver.id) || !accept(diver)) continue;
    if (await busy(db, shopId, diver.id, window)) continue;
    used.add(diver.id);
    return diver;
  }
  return null;
}

/** Seats taken on a departure, cancelled ones aside. */
export async function seatsTaken(db: DbExecutor, tripId: string): Promise<number> {
  const rows = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), seatNotCancelled));
  return rows.length;
}

/**
 * Tomorrow's first plain boat with two seats to spare: no course, no nitrox
 * gate, in the shop's own day.
 */
export async function tomorrowsBoat(db: DbExecutor, shopId: string) {
  const tomorrow = shopDayBounds(new Date(nowDate().getTime() + DAY_MS), DEMO_SHOP_TIMEZONE);
  const rows = await db
    .select({
      trip: getViewSelectedFields(trips),
      requiresNitrox: tripRequirements.requiresNitrox,
    })
    .from(trips)
    .leftJoin(tripRequirements, eq(tripRequirements.tripId, trips.id))
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        eq(trips.diveMode, "boat"),
        isNull(trips.courseId),
        lt(trips.startsAt, tomorrow.to),
        gt(trips.startsAt, tomorrow.from),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title));
  for (const row of rows) {
    if (row.requiresNitrox) continue;
    if (row.trip.capacity - (await seatsTaken(db, row.trip.id)) >= 2) return row.trip;
  }
  return null;
}

/** Days back to the last Saturday before the shop's today. */
export function daysSinceLastSaturday(now: Date): number {
  const wall = utcToWallTime(now, DEMO_SHOP_TIMEZONE);
  const weekday = new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay();
  const back = (weekday - 6 + 7) % 7;
  return back === 0 ? 7 : back;
}

export async function siteAndLens(db: DbExecutor, shopId: string, site: string, lens: string) {
  const [siteRow] = await db
    .select({ id: diveSites.id })
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), eq(diveSites.name, site)));
  const [lensRow] = await db
    .select({ id: tripLenses.id })
    .from(tripLenses)
    .where(
      and(eq(tripLenses.shopId, shopId), eq(tripLenses.name, lens), isNull(tripLenses.deletedAt)),
    );
  return { diveSiteId: siteRow?.id ?? null, lensId: lensRow?.id ?? null };
}
