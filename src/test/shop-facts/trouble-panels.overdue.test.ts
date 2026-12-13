import { and, eq, isNotNull } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings, gearItems, gearReservations } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { runGearOverdue } from "./trouble-panels";

const ctx = fileScopedShopContext();

it("sends out the kit BCD #2 is still reserved with, never one it already came back from", async () => {
  const { db, shop } = ctx;
  const [unit] = await db
    .select({ id: gearItems.id })
    .from(gearItems)
    .where(and(eq(gearItems.shopId, shop.id), eq(gearItems.label, "BCD #2")));
  if (!unit) throw new Error("Seeded BCD #2 missing");
  const earlier = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(eq(bookings.shopId, shop.id))
    .orderBy(bookings.id)
    .limit(12);
  const held = await db
    .select({ bookingId: gearReservations.bookingId })
    .from(gearReservations)
    .where(eq(gearReservations.gearItemId, unit.id));
  await db.insert(gearReservations).values(
    earlier
      .filter(({ id }) => !held.some(({ bookingId }) => bookingId === id))
      .map(({ id }, index) => ({
        shopId: shop.id,
        gearItemId: unit.id,
        bookingId: id,
        reservedFrom: `2020-01-${String(index + 1).padStart(2, "0")}`,
        reservedUntil: `2020-01-${String(index + 1).padStart(2, "0")}`,
        checkedOutAt: new Date(`2020-01-${String(index + 1).padStart(2, "0")}T08:00:00Z`),
        returnedAt: new Date(`2020-01-${String(index + 1).padStart(2, "0")}T16:00:00Z`),
      })),
  );
  await runGearOverdue(db, shop.id, nowDate(), shop.timezone);
  const out = await db
    .select({
      returnedAt: gearReservations.returnedAt,
      releasedAt: gearReservations.releasedAt,
    })
    .from(gearReservations)
    .innerJoin(gearItems, eq(gearItems.id, gearReservations.gearItemId))
    .where(
      and(
        eq(gearReservations.shopId, shop.id),
        eq(gearItems.label, "BCD #2"),
        isNotNull(gearReservations.checkedOutAt),
      ),
    );
  const all = await db
    .select({ id: gearReservations.id })
    .from(gearReservations)
    .innerJoin(gearItems, eq(gearItems.id, gearReservations.gearItemId))
    .where(and(eq(gearReservations.shopId, shop.id), eq(gearItems.label, "BCD #2")));
  expect(all.length).toBeGreaterThan(10);
  expect(out.filter((row) => row.returnedAt === null && row.releasedAt === null)).toHaveLength(1);
});
