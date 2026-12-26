import { describe, expect, it } from "vitest";
import { gearReservations } from "@/db/schema";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  gearShopContext,
  mustCreate,
  shopBooking,
} from "@/test/substrate-fixtures/db/gear-test-fixtures";
import { createGearItem, editGearItem, setGearItemStatus } from "./gear-items";
import { getGearItemDetail } from "./gear-register";

const ctx = fileScopedShopContext();

/** Pulling is the safe direction: a unit still on the wall must come off it, however old the page. */
describe("Pull for service from a page read a few minutes ago", () => {
  async function regulator(label: string) {
    const { db, shop } = await gearShopContext(ctx);
    const item = mustCreate(
      await createGearItem(db, { shopId: shop.id, kind: "regulator", label }),
    );
    const now = nowDate();
    const pull = (seenAt: Date) =>
      setGearItemStatus(db, {
        shopId: shop.id,
        gearItemId: item.id,
        status: "needs_service",
        serviceNote: "second stage free-flows",
        seenAt,
      });
    const status = async () => (await getGearItemDetail(db, shop.id, item.id))?.item.status;
    return { db, shop, item, now, pull, status };
  }

  it("takes it off the wall when it came back with a problem meanwhile", async () => {
    const { db, shop, item, now, pull, status } = await regulator("REG #concern");
    const seenAt = new Date(now.getTime() + 60_000);
    const holder = await shopBooking(db, shop.id, "Noa Returner");
    const day = calendarDateInTimezone(now, shop.timezone);
    await db.insert(gearReservations).values({
      shopId: shop.id,
      gearItemId: item.id,
      bookingId: holder.bookingId,
      reservedFrom: day,
      reservedUntil: day,
      checkedOutAt: now,
      returnedAt: new Date(seenAt.getTime() + 60_000),
      returnOutcome: "service_concern",
      returnNote: "breathes wet",
    });
    await pull(seenAt);
    expect(await status()).toBe("needs_service");
  });

  it("takes it off the wall when somebody only corrected its serial number", async () => {
    const { db, shop, item, now, pull, status } = await regulator("REG #serial");
    const edited = await editGearItem(db, {
      shopId: shop.id,
      gearItemId: item.id,
      kind: "regulator",
      label: "REG #serial",
      serialNumber: "AB123",
    });
    expect(edited.ok).toBe(true);
    await pull(new Date(now.getTime() - 60_000));
    expect(await status()).toBe("needs_service");
  });
});
