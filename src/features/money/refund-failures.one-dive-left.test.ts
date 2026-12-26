import "@/test/harness";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { countDivesSpentOnBooking } from "@/db/money/dive-packages";
import { getBookingPayment } from "@/db/money/payments";
import { bookings, divePackageEntitlements } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, type MoneyWorld, openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();
const SMALL_CENTS = 500;

async function paymentBlockers({ shopId, tripId, seatIds }: MoneyWorld) {
  await upsertTripRequirements(ctx.db, {
    shopId,
    tripId,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
  });
  const readiness = await getBookingReadiness(ctx.db, shopId, seatIds.ana);
  return readiness?.blockers.map(({ code }) => code).filter((code) => code.startsWith("payment"));
}

const payment = ({ shopId, seatIds }: MoneyWorld) => getBookingPayment(ctx.db, shopId, seatIds.ana);

async function sendBackAndBounceFive(world: MoneyWorld) {
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS - SMALL_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.refundFailed(ctx.db, "deposit", { id: "re_small", cents: SMALL_CENTS });
  expect(await payment(world)).toMatchObject({ amountCents: SMALL_CENTS });
}

async function leaveOneDive(world: MoneyWorld) {
  const { personId } = firstRow(
    await ctx.db.select().from(bookings).where(eq(bookings.id, world.seatIds.ana)),
    "Ana's seat",
  );
  const unspent = await ctx.db
    .select({ id: divePackageEntitlements.id })
    .from(divePackageEntitlements)
    .where(
      and(
        eq(divePackageEntitlements.personId, personId),
        isNull(divePackageEntitlements.bookingId),
      ),
    );
  await ctx.db.delete(divePackageEntitlements).where(
    inArray(
      divePackageEntitlements.id,
      unspent.slice(1).map(({ id }) => id),
    ),
  );
}

async function backOnTheBoatWithOneDiveLeft({ bounces }: { bounces: boolean }) {
  const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
  await leaveOneDive(world);
  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.cancel(ctx.db, "ana", () => "refused");
  if (bounces) await sendBackAndBounceFive(world);
  else await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.restore(ctx.db, "ana");
  expect(await countDivesSpentOnBooking(ctx.db, world.shopId, world.seatIds.ana)).toBe(1);
  return world;
}

describe("one prepaid dive left on a two-tank trip, the deposit already sent back", () => {
  it("holds the diver when every refund landed", async () => {
    const world = await backOnTheBoatWithOneDiveLeft({ bounces: false });
    expect(await paymentBlockers(world)).toEqual(["payment_refunded"]);
  });

  it("holds the diver just the same when $5 of it bounced", async () => {
    const world = await backOnTheBoatWithOneDiveLeft({ bounces: true });
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  });
});

describe("one prepaid dive left on a two-tank trip, only rental gear paid for", () => {
  it("still asks for the fare", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
    await leaveOneDive(world);
    await world.payForGear(ctx.db);
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.restore(ctx.db, "ana");
    expect(await countDivesSpentOnBooking(ctx.db, world.shopId, world.seatIds.ana)).toBe(1);
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  });
});
