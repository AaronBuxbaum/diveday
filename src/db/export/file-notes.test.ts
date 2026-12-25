import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordNotificationDelivery } from "@/db/messages/notifications";
import {
  countSpendableDives,
  createDivePackage,
  grantPackageEntitlements,
} from "@/db/money/dive-packages";
import { boats, orders } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson } from "@/test/rows";
import { DEPOSIT_CENTS, seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";
import { setBookingPayment } from "@/test/seat-payment";
import { loadShopExportBundleInput } from ".";
import { table } from "./bundle-table.test-support";

const ctx = fileScopedShopContext();

async function exported(file: string) {
  const input = await loadShopExportBundleInput(ctx.db, ctx.shop.id);
  if (!input) throw new Error("shop failed to load");
  const { header, rows, note } = table(input, file);
  return {
    note,
    rows: rows.map((row) => Object.fromEntries(header.map((name, at) => [name, row[at]]))),
  };
}

describe("a file's note says what its rows say", () => {
  it("does not call a boat's total occupants the seats it sells", async () => {
    const [boat] = await ctx.db.select().from(boats).where(eq(boats.shopId, ctx.shop.id)).limit(1);
    const { rows, note } = await exported("boats.csv");
    expect(rows.find((row) => row.id === boat?.id)?.capacity).toBe(boat?.capacity);
    expect(note).not.toContain("the seats each sells");
  });

  it("does not say a provider's change leaves the recorder blank when it keeps the cash staffer", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    const staffer = await insertPerson(ctx.db, ctx.shop.id, { fullName: "Keiko Counter" });
    await setBookingPayment(ctx.db, {
      shopId: two.shopId,
      bookingId: two.bookingId,
      status: "deposit_paid",
      amountCents: 4_000,
      manualHeldCents: 4_000,
      method: "cash",
      currency: "usd",
      recordedByPersonId: staffer.id,
    });
    await two.pay("deposit");
    const { rows, note } = await exported("booking_payment_events.csv");
    const settled = rows.find(
      (row) => row.booking_id === two.bookingId && row.operation === "checkout_settled",
    );
    expect(settled).toMatchObject({
      provider: "mixed",
      source_held_cents: DEPOSIT_CENTS,
      recorded_by_name: "Keiko Counter",
    });
    expect(note).not.toContain("blank when a provider made the change");
  });

  it("does not say one row per message when a resent waiver link has two", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    for (const providerMessageId of ["first-link", "second-link"])
      await recordNotificationDelivery(ctx.db, {
        shopId: two.shopId,
        bookingId: two.bookingId,
        kind: "waiver_request",
        delivery: { status: "sent", providerMessageId },
      });
    const { rows, note } = await exported("notification_deliveries.csv");
    expect(
      rows.filter((row) => row.booking_id === two.bookingId && row.kind === "waiver_request"),
    ).toHaveLength(2);
    expect(note).not.toContain("One row per booking, message kind and channel");
  });

  it("does not call an expired or refunded package dive still owed", async () => {
    const { db, shop } = ctx;
    const diver = await insertPerson(db, shop.id, { fullName: "Lapsed Diver" });
    for (const [status, validUntil] of [
      ["paid", "2020-01-01"],
      ["refunded", null],
    ] as const) {
      const [order] = await db
        .insert(orders)
        .values({
          shopId: shop.id,
          personId: diver.id,
          createdByPersonId: diver.id,
          source: "public",
          collection: "cash",
          status,
          paidAt: nowDate(),
          ...(status === "refunded" ? { refundedAt: nowDate(), refundedCents: 50_000 } : {}),
          totalCents: 50_000,
          amountPaidCents: status === "refunded" ? 0 : 50_000,
          currency: "usd",
        })
        .returning();
      const pkg = await createDivePackage(db, {
        shopId: shop.id,
        name: `One dive ${status}`,
        diveCount: 1,
        priceCents: 50_000,
        scope: "all",
        validUntil,
      });
      if (!order || !pkg) throw new Error("no package sold");
      await grantPackageEntitlements(db, {
        shopId: shop.id,
        packageId: pkg.id,
        personId: diver.id,
        orderId: order.id,
        diveCount: 1,
        validUntil,
      });
    }
    const { rows, note } = await exported("dive_package_entitlements.csv");
    const unspent = rows.filter((row) => row.person_id === diver.id && row.booking_id === null);
    expect(unspent).toHaveLength(2);
    expect(await countSpendableDives(db, shop.id, diver.id)).toBe(0);
    expect(note).not.toContain(
      "A row with no booking_id is an unused dive the diver is still owed",
    );
  });
});
