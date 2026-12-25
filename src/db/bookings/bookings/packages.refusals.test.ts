import "@/test/harness";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { countDivesSpentOnBooking } from "@/db/money/dive-packages";
import { bookings, divePackageEntitlements } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { openMoneyWorld } from "@/test/seat-money-world";
import { settleConfirmedPackageCoverage } from "./packages";

const ctx = fileScopedShopContext();

async function anaHoldsAPackage() {
  const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
  const { shopId, seatIds } = world;
  const { personId } = firstRow(
    await ctx.db.select().from(bookings).where(eq(bookings.id, seatIds.ana)),
    "Ana's seat",
  );
  return { world, seat: { shopId, bookingId: seatIds.ana, personId } };
}

it("spends a confirmed diver's dives and names the first one on the seat", async () => {
  const { world, seat } = await anaHoldsAPackage();
  await settleConfirmedPackageCoverage(ctx.db, seat);
  const spent = await ctx.db
    .select({ id: divePackageEntitlements.id })
    .from(divePackageEntitlements)
    .where(eq(divePackageEntitlements.bookingId, seat.bookingId));
  expect(spent).toHaveLength(2);
  const books = (await world.books(ctx.db)).seats.ana;
  expect(books).toMatchObject({ status: "paid", provider: "dive_package", divesSpent: 2 });
});

it.each([
  ["a cancelled seat", { status: "cancelled" as const }, {}],
  ["a seat this shop does not have", {}, { bookingId: randomUUID() }],
])("spends no dive on %s", async (_which, change, named) => {
  const { seat } = await anaHoldsAPackage();
  await ctx.db
    .update(bookings)
    .set({ status: "booked", ...change })
    .where(eq(bookings.id, seat.bookingId));
  await settleConfirmedPackageCoverage(ctx.db, { ...seat, ...named });
  expect(await countDivesSpentOnBooking(ctx.db, seat.shopId, seat.bookingId)).toBe(0);
});
