import "@/test/harness";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { countDivesSpentOnBooking } from "@/db/money/dive-packages";
import { bookings } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertTrip } from "@/test/rows";
import { openMoneyWorld } from "@/test/seat-money-world";
import { moveBooking } from "./move";

const ctx = fileScopedShopContext();

it.each([
  { diver: "a confirmed diver", unconfirmed: false, spent: 2 },
  { diver: "a diver whose identity is unconfirmed", unconfirmed: true, spent: 0 },
])("a moved seat spends $spent package dives for $diver", async ({ unconfirmed, spent }) => {
  const { db } = ctx;
  const { shopId, tripId, seatIds } = await openMoneyWorld(ctx, {
    seats: ["ana"],
    package: "bought after booking",
  });
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: unconfirmed ? nowDate() : null })
    .where(eq(bookings.id, seatIds.ana));
  const to = await insertTrip(db, shopId, { plannedDives: 2 });
  expect(
    await moveBooking(db, {
      shopId,
      fromTripId: tripId,
      toTripId: to.id,
      bookingId: seatIds.ana,
    }),
  ).toMatchObject({ ok: true });
  expect(await countDivesSpentOnBooking(db, shopId, seatIds.ana)).toBe(spent);
});
