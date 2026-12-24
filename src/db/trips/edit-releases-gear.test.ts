import { describe, expect, it } from "vitest";
import { listTripGearAssignments } from "@/db/gear/gear-availability";
import { createGearItem } from "@/db/gear/gear-items";
import { reserveGearUnit } from "@/db/gear/gear-reservations";
import { fileScopedShopContext } from "@/test/db";
import {
  gearShopContext,
  mustCreate,
  SETUP_PICK,
  shopBooking,
} from "@/test/substrate-fixtures/db/gear-test-fixtures";
import { editTripSection } from "./trips-record";
import { moveTrip } from "./trips-schedule";

const ctx = fileScopedShopContext();
const day = (n: number, hour: number) => new Date(Date.UTC(2026, 8, n, hour));

async function bcdHeldByMayaOnTheFirstAndLenaOnTheSecond() {
  const { db, shop } = await gearShopContext(ctx);
  const maya = await shopBooking(db, shop.id, "Maya Reyes");
  const lena = await shopBooking(db, shop.id, "Lena Fischer");
  expect(await moveTrip(db, shop.id, lena.trip.id, day(2, 12))).toMatchObject({ ok: true });
  const bcd = mustCreate(
    await createGearItem(db, { shopId: shop.id, kind: "bcd", label: "BCD #8", size: "M" }),
  );
  for (const [bookingId, on] of [
    [maya.bookingId, "2026-09-01"],
    [lena.bookingId, "2026-09-02"],
  ] as const) {
    expect(
      await reserveGearUnit(db, {
        shopId: shop.id,
        gearItemId: bcd.id,
        bookingId,
        reservedFrom: on,
        reservedUntil: on,
        screen: SETUP_PICK,
      }),
    ).toMatchObject({ ok: true });
  }
  const mayasGear = async () =>
    (await listTripGearAssignments(db, shop.id, maya.trip.id)).get(maya.bookingId)?.length ?? 0;
  expect(await mayasGear()).toBe(1);
  return { db, shop, maya, mayasGear };
}

describe("a departure's own form taking a diver's set-aside BCD away", () => {
  it("says the BCD was let go when the day moves, as the schedule board's move does", async () => {
    const { db, shop, maya, mayasGear } = await bcdHeldByMayaOnTheFirstAndLenaOnTheSecond();
    const edited = await editTripSection(db, shop.id, maya.trip.id, {
      startsAt: day(2, 12),
      endsAt: day(2, 16),
    });
    expect(await mayasGear()).toBe(0);
    expect(edited).toMatchObject({ ok: true, gearReleased: 1 });
  });

  it("says so when only the return time runs past midnight", async () => {
    const { db, shop, maya, mayasGear } = await bcdHeldByMayaOnTheFirstAndLenaOnTheSecond();
    const halfPastMidnightInNewYork = new Date("2026-09-02T04:30:00Z");
    const edited = await editTripSection(db, shop.id, maya.trip.id, {
      endsAt: halfPastMidnightInNewYork,
    });
    expect(await mayasGear()).toBe(0);
    expect(edited).toMatchObject({ ok: true, gearReleased: 1 });
  });
});
