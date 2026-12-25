import { randomUUID } from "node:crypto";
import type { AppDb } from "@/db/client";
import { tripAssignments, tripScheduleDays } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";

const HOUR_MS = 3_600_000;

export const fromNow = (hours: number) => new Date(nowDate().getTime() + hours * HOUR_MS);

export async function insertScheduledTrip(
  db: AppDb,
  a: ShopA,
  startsAt: Date,
  over: Parameters<typeof insertTrip>[2] = {},
) {
  const endsAt = new Date(startsAt.getTime() + 4 * HOUR_MS);
  const trip = await insertTrip(db, a.shopId, { ...over, startsAt, endsAt });
  await db.insert(tripScheduleDays).values({ tripId: trip.id, dayNumber: 1, startsAt, endsAt });
  return trip;
}

export async function insertReachableDiver(db: AppDb, a: ShopA, tripId: string) {
  const person = await insertPerson(db, a.shopId, {
    fullName: "Swept Diver",
    email: `${randomUUID()}@example.com`,
    phone: "+13055550142",
    locale: "es-ES",
  });
  const booking = await insertBooking(db, { shopId: a.shopId, tripId, personId: person.id });
  return { person, booking };
}

export async function assignCrew(db: AppDb, a: ShopA, tripId: string) {
  await db.insert(tripAssignments).values({ shopId: a.shopId, tripId, personId: a.staffId });
}
