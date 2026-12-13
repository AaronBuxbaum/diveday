import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { staffShifts } from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { createStaffShift, crewShiftCoverage } from "./store";

const ctx = fileScopedShopContext();

describe("crewShiftCoverage", () => {
  it("reports which of a trip's crew have a shift overlapping the trip window", async () => {
    const { db, shop } = ctx;
    await db.delete(staffShifts).where(eq(staffShifts.shopId, shop.id));
    const staff = await listStaff(db, shop.id);
    const [onShift, offShift] = staff;
    if (!onShift || !offShift) throw new Error("seeded staffing fixture needs two staff");
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("seeded upcoming trip missing");

    const shift = await createStaffShift(db, {
      shopId: shop.id,
      personId: onShift.person.id,
      startsAt: new Date(trip.startsAt.getTime() - 30 * 60 * 1000),
      endsAt: new Date(trip.endsAt.getTime() + 30 * 60 * 1000),
    });
    expect(shift.ok).toBe(true);

    const covered = await crewShiftCoverage(db, shop.id, trip, [
      onShift.person.id,
      offShift.person.id,
    ]);
    expect(covered?.has(onShift.person.id)).toBe(true);
    expect(covered?.has(offShift.person.id)).toBe(false);
  });

  it("returns an empty set for no crew at a shop that schedules shifts", async () => {
    // The seeded fixture already carries staff shifts, so this shop "uses
    // shifts" — an empty crew list is then an empty answer, never null.
    const { db, shop } = ctx;
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("seeded upcoming trip missing");
    expect(await crewShiftCoverage(db, shop.id, trip, [])).toEqual(new Set());
  });

  it("answers null only when the shop explicitly disables shift scheduling", async () => {
    const { db, shop } = ctx;
    await db.delete(staffShifts).where(eq(staffShifts.shopId, shop.id));
    const { shops } = await import("@/db/schema");
    await db.update(shops).set({ crewScheduleEnabled: false }).where(eq(shops.id, shop.id));
    const staff = await listStaff(db, shop.id);
    const [crew] = staff;
    if (!crew) throw new Error("seeded staffing fixture needs staff");
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("seeded upcoming trip missing");
    expect(await crewShiftCoverage(db, shop.id, trip, [crew.person.id])).toBeNull();
    expect(await crewShiftCoverage(db, shop.id, trip, [])).toBeNull();
  });
});
