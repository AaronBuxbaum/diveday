import { expect, it } from "vitest";
import { tripRequirements } from "@/db/schema";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { readWeeklyDigestFacts } from "./digest";

const ctx = fileScopedShopContext();

it("leaves a practice departure and its test seat out of the Monday email's week ahead", async () => {
  const { db, shop } = ctx;
  const monday = new Date(nowDate());
  monday.setUTCHours(14, 0, 0, 0);
  while (monday.getUTCDay() !== 1 || monday <= nowDate())
    monday.setUTCDate(monday.getUTCDate() + 1);
  const read = async () => {
    const { reports } = (await readWeeklyDigestFacts(db, shop, monday)).grades;
    return { week: reports.thisWeek, waivers: reports.waiversOutstanding };
  };
  const before = await read();
  const trip = await insertTrip(db, shop.id, {
    startsAt: new Date(monday.getTime() + 24 * HOUR_MS),
    endsAt: new Date(monday.getTime() + 28 * HOUR_MS),
    isRehearsal: true,
    isPrivate: true,
  });
  await db
    .insert(tripRequirements)
    .values({ shopId: shop.id, tripId: trip.id, requiresWaiver: true });
  const diver = await insertPerson(db, shop.id);
  await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });
  expect(await read()).toEqual(before);
});
