import { describe, expect, it } from "vitest";
import { causalMeetingDay } from "@/db/boarding/roll-call-causal-store";
import { tripCourseCrewCounts } from "@/db/bookings/bookings";
import { tripScheduleDays } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import { insertTripAssignment } from "@/test/rows";
import { lastDayStartsAt } from "./departure-notes";

const ctx = fileScopedShopContext();
const DAY_MS = 86_400_000;

async function twoDayDeparture() {
  const { db } = ctx;
  const theirs = await otherShop(db);
  const { trip } = theirs;
  const second = new Date(trip.startsAt.getTime() + DAY_MS);
  await db.insert(tripScheduleDays).values([
    { tripId: trip.id, dayNumber: 1, startsAt: trip.startsAt, endsAt: trip.endsAt },
    {
      tripId: trip.id,
      dayNumber: 2,
      startsAt: second,
      endsAt: new Date(second.getTime() + DAY_MS / 24),
    },
  ]);
  return { ...theirs, second };
}

describe("a departure's own rows, asked as another shop", () => {
  it("lastDayStartsAt reads the last day only for the owning shop", async () => {
    const { shop, trip, second } = await twoDayDeparture();
    expect(await lastDayStartsAt(ctx.db, { shopId: shop.id, tripId: trip.id })).toEqual(second);
    expect(await lastDayStartsAt(ctx.db, { shopId: ctx.shop.id, tripId: trip.id })).toBeNull();
  });

  it("causalMeetingDay counts the meeting days only for the owning shop", async () => {
    const { shop, trip } = await twoDayDeparture();
    expect(await causalMeetingDay(ctx.db, { shopId: shop.id, tripId: trip.id }, 1)).toBe(1);
    expect(await causalMeetingDay(ctx.db, { shopId: ctx.shop.id, tripId: trip.id }, 1)).toBe(0);
  });

  it("tripCourseCrewCounts counts the crew only for the owning shop", async () => {
    const { shop, trip, person } = await twoDayDeparture();
    await insertTripAssignment(ctx.db, { shopId: shop.id, tripId: trip.id, personId: person.id });
    const none = { instructorCount: 0, assistantCount: 0 };
    expect(await tripCourseCrewCounts(ctx.db, { shopId: shop.id, tripId: trip.id })).not.toEqual(
      none,
    );
    expect(await tripCourseCrewCounts(ctx.db, { shopId: ctx.shop.id, tripId: trip.id })).toEqual(
      none,
    );
  });
});
