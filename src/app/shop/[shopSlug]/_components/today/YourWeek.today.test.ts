import { expect, it } from "vitest";
import { createTrip, setTripCrew } from "@/db/trips/trips";
import { HOUR_MS, MINUTE_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { YourWeek } from "./YourWeek";

const ctx = fileScopedShopContext();

it("offers a captain Can't make it on a boat leaving later today, never on one that has left", async () => {
  const { db, shop } = ctx;
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  const now = new Date(nowMs() + 400 * 24 * HOUR_MS);
  const boat = async (title: string, startsAt: Date) => {
    const endsAt = new Date(startsAt.getTime() + 30 * MINUTE_MS);
    const trip = await createTrip(db, { shopId: shop.id, title, startsAt, endsAt, capacity: 8 });
    if (!trip) throw new Error("trip not created");
    expect(await setTripCrew(db, shop.id, trip.id, [captain])).toBe(true);
  };
  await boat("Left already", new Date(now.getTime() - HOUR_MS));
  await boat("Leaves in a minute", new Date(now.getTime() + MINUTE_MS));
  const week = await YourWeek({
    db,
    shopId: shop.id,
    shopSlug: shop.slug,
    personId: captain,
    timeZone: shop.timezone,
    locale: "en-US",
    now,
    diversPerDivemaster: shop.diversPerDivemaster,
    listedTripIds: [],
  });
  expect(week?.props.lines.map((line: { title: string }) => line.title)).toEqual([
    "Leaves in a minute",
  ]);
});
