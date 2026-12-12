import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import { collectionEntries } from "@/db/schema";
import { paymentMarkFactsForTrip } from "@/features/money/payment-marks";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { seedCashReceipt, seedMixedCashReceipt, seedMixedDeposit } from "./collection-billing";

const ctx = fileScopedShopContext();
describe("collection billing browser facts", () => {
  it("opens a real cash receipt without creating an online capture", async () => {
    const { db, shop } = ctx;
    const actor = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const fact = await seedCashReceipt(db, shop, actor, nowDate());
    expect(await getBookingPayment(db, shop.id, fact.bookingId)).toMatchObject({
      provider: null,
      amountCents: 12_000,
      manualHeldCents: 12_000,
    });
    expect(
      (
        await db
          .select()
          .from(collectionEntries)
          .where(eq(collectionEntries.sourceId, fact.bookingId))
      ).map((entry) => entry.amountCents),
    ).toEqual([12_000]);
  });
  it("opens a priced seat whose real checkout leaves an exact external balance", async () => {
    const { db, shop } = ctx;
    const fact = await seedMixedDeposit(db, shop, nowDate());
    expect(await getBookingPayment(db, shop.id, fact.bookingId)).toMatchObject({
      provider: "stripe",
      providerRef: `cs_visual_${fact.bookingId}`,
      status: "deposit_paid",
      amountCents: 5_000,
      manualHeldCents: 0,
    });
    expect(
      (await paymentMarkFactsForTrip(db, shop.id, fact.tripId)).get(fact.bookingId),
    ).toMatchObject({ balanceOwedCents: 7_000 });
  });
  it("opens the dedicated external-return control with only cash available to return", async () => {
    const { db, shop } = ctx;
    const actor = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const fact = await seedMixedCashReceipt(db, shop, actor, nowDate());
    expect(await getBookingPayment(db, shop.id, fact.bookingId)).toMatchObject({
      provider: "mixed",
      amountCents: 12_000,
      manualHeldCents: 7_000,
    });
    expect(
      (await paymentMarkFactsForTrip(db, shop.id, fact.tripId)).get(fact.bookingId),
    ).toMatchObject({ onlineHeldCents: 5_000, manualHeldCents: 7_000 });
  });
});
