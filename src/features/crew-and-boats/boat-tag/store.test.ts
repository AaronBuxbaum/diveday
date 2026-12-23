import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { tripScheduleDays, tripStageEvents } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { createTrip } from "@/db/trips/trips-create";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { shopDayBounds } from "@/lib/time/zoned";
import { fileScopedShopContext } from "@/test/db";
import { boatTagLanding } from "./store";

const ctx = fileScopedShopContext();
const HOUR = 60 * 60 * 1000;
const UNKNOWN = "00000000-0000-4000-8000-000000000000";

async function owner() {
  const staff = await listStaff(ctx.db, ctx.shop.id);
  const member = staff.find((entry) => entry.roles.includes("owner"));
  if (!member) throw new Error("seeded shop has no owner");
  return member.person.id;
}

/** Noon on a day far from the seed, in the shop's own zone. */
function noonOfQuietDay() {
  const { from } = shopDayBounds(new Date(Date.UTC(2031, 2, 12, 12)), ctx.shop.timezone);
  return new Date(from.getTime() + 12 * HOUR);
}

describe("boatTagLanding", () => {
  it("opens the boat's departure today for live crew of its shop", async () => {
    const boat = await createBoat(ctx.db, {
      shopId: ctx.shop.id,
      name: "Tag Runner",
      capacity: 12,
    });
    const now = noonOfQuietDay();
    const trip = await createTrip(ctx.db, {
      shopId: ctx.shop.id,
      title: "Afternoon two-tank",
      startsAt: new Date(now.getTime() + 2 * HOUR),
      endsAt: new Date(now.getTime() + 6 * HOUR),
      capacity: 10,
      boatId: boat.id,
    });
    expect(await boatTagLanding(ctx.db, { boatId: boat.id, personId: await owner(), now })).toEqual(
      { kind: "departure", shopSlug: ctx.shop.slug, tripId: trip?.id },
    );
  });

  it("says the boat has nothing today rather than guessing another day", async () => {
    const boat = await createBoat(ctx.db, {
      shopId: ctx.shop.id,
      name: "Quiet Hull",
      capacity: 12,
    });
    expect(
      await boatTagLanding(ctx.db, {
        boatId: boat.id,
        personId: await owner(),
        now: noonOfQuietDay(),
      }),
    ).toEqual({ kind: "none_today", shopSlug: ctx.shop.slug, boatName: "Quiet Hull" });
  });

  it("tells someone who is not this shop's crew nothing about the boat", async () => {
    const boat = await createBoat(ctx.db, {
      shopId: ctx.shop.id,
      name: "Private Hull",
      capacity: 12,
    });
    expect(
      await boatTagLanding(ctx.db, { boatId: boat.id, personId: UNKNOWN, now: noonOfQuietDay() }),
    ).toEqual({ kind: "not_crew" });
  });

  it("knows no boat that is not there", async () => {
    expect(
      await boatTagLanding(ctx.db, {
        boatId: UNKNOWN,
        personId: await owner(),
        now: noonOfQuietDay(),
      }),
    ).toEqual({ kind: "unknown" });
  });

  it("stays on the morning boat while its crew says it is at sea, past the clock's rule", async () => {
    const boat = await createBoat(ctx.db, { shopId: ctx.shop.id, name: "Late Hull", capacity: 12 });
    const now = noonOfQuietDay();
    const morning = await createTrip(ctx.db, {
      shopId: ctx.shop.id,
      title: "Morning two-tank",
      startsAt: new Date(now.getTime() - 5 * HOUR),
      endsAt: new Date(now.getTime() - 2 * HOUR),
      capacity: 10,
      boatId: boat.id,
    });
    await createTrip(ctx.db, {
      shopId: ctx.shop.id,
      title: "Afternoon two-tank",
      startsAt: new Date(now.getTime() + 1 * HOUR),
      endsAt: new Date(now.getTime() + 4 * HOUR),
      capacity: 10,
      boatId: boat.id,
    });
    if (!morning) throw new Error("fixture trip missing");
    const personId = await owner();
    await ctx.db.insert(tripStageEvents).values({
      shopId: ctx.shop.id,
      tripId: morning.id,
      stage: "heading_in",
      recordedByPersonId: personId,
      recordedAt: new Date(now.getTime() - 30 * 60 * 1000),
    });
    expect(await boatTagLanding(ctx.db, { boatId: boat.id, personId, now })).toEqual({
      kind: "departure",
      shopSlug: ctx.shop.slug,
      tripId: morning.id,
    });
  });

  it("opens day two of a course that began on an earlier day", async () => {
    const boat = await createBoat(ctx.db, {
      shopId: ctx.shop.id,
      name: "Course Hull",
      capacity: 12,
    });
    const now = noonOfQuietDay();
    const dayTwo = new Date(now.getTime() + 1 * HOUR);
    const dayOne = new Date(dayTwo.getTime() - 24 * HOUR);
    const course = await createTrip(ctx.db, {
      shopId: ctx.shop.id,
      title: "Two-day course",
      startsAt: dayOne,
      endsAt: new Date(dayTwo.getTime() + 3 * HOUR),
      capacity: 6,
      boatId: boat.id,
    });
    if (!course) throw new Error("fixture trip missing");
    await ctx.db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, course.id));
    await ctx.db.insert(tripScheduleDays).values([
      {
        tripId: course.id,
        dayNumber: 1,
        startsAt: dayOne,
        endsAt: new Date(dayOne.getTime() + 3 * HOUR),
      },
      {
        tripId: course.id,
        dayNumber: 2,
        startsAt: dayTwo,
        endsAt: new Date(dayTwo.getTime() + 3 * HOUR),
      },
    ]);
    expect(await boatTagLanding(ctx.db, { boatId: boat.id, personId: await owner(), now })).toEqual(
      { kind: "departure", shopSlug: ctx.shop.slug, tripId: course.id },
    );
  });
});
