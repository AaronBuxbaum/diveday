import { describe, expect, it } from "vitest";
import { listStaff } from "@/db/trips";
import { createTrip } from "@/db/trips-create";
import { shopDayBounds } from "@/lib/zoned";
import { fileScopedShopContext } from "@/test/db";
import { createBoat } from "../boats/store";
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
    const boat = await createBoat(ctx.db, ctx.shop.id, "Tag Runner", 12);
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
    const boat = await createBoat(ctx.db, ctx.shop.id, "Quiet Hull", 12);
    expect(
      await boatTagLanding(ctx.db, {
        boatId: boat.id,
        personId: await owner(),
        now: noonOfQuietDay(),
      }),
    ).toEqual({ kind: "none_today", shopSlug: ctx.shop.slug, boatName: "Quiet Hull" });
  });

  it("tells someone who is not this shop's crew nothing about the boat", async () => {
    const boat = await createBoat(ctx.db, ctx.shop.id, "Private Hull", 12);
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
});
