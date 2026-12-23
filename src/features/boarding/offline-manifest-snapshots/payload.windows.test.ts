import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import "@/test/fake-i18n-request";
import { tripScheduleDays } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { buildOfflineManifestCopies } from "./payload";

const ctx = fileScopedShopContext();
const day = (dayNumber: number) => ({
  dayNumber,
  startsAt: new Date(`2035-04-1${dayNumber}T12:00:00.000Z`),
  endsAt: new Date(`2035-04-1${dayNumber}T16:00:00.000Z`),
});

async function copyOf(days: ReturnType<typeof day>[]) {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Copied departure",
    startsAt: day(1).startsAt,
    endsAt: (days.at(-1) ?? day(1)).endsAt,
    capacity: 8,
    scheduleDays: days,
  });
  if (trip && days.length === 0)
    await db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, trip.id));
  const [staff] = await listStaff(db, shop.id);
  if (!trip || !staff) throw new Error("fixture missing");
  const copy = await buildOfflineManifestCopies(db, shop, staff.person.id, [trip.id]);
  return { tripId: trip.id, copy };
}

it("names meeting days only for a departure that has them", async () => {
  const one = await copyOf([]);
  expect(one.copy.payloads).toHaveLength(1);
  expect(one.copy.payloads[0]?.rollCallMeetingDays).toBeUndefined();
  expect(Object.keys(one.copy.mayHoldMedicalAlertWords)).toEqual([one.tripId]);
  const two = await copyOf([day(1), day(2)]);
  expect(two.copy.payloads[0]?.rollCallMeetingDays).toEqual(
    [day(1), day(2)].map(({ startsAt, endsAt }) => ({
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    })),
  );
});
