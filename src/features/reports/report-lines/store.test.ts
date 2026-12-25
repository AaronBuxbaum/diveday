import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { type PaymentEntrySeed, paymentEntries } from "@/db/money/payments";
import {
  bookingPaymentEvents,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  divePackageEntitlements,
  divePackages,
  importedPaymentHistory,
  orderLineItems,
  orders,
  stripePayouts,
  workOrderBills,
  workOrders,
} from "@/db/schema/index";
import type { ShopCurrency } from "@/lib/money/money";
import { nowDate } from "@/lib/time/clock";
import { fileScopedEmptyContext } from "@/test/db";
import { insertBooking, insertCourse, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import { sourcesDisagreeBecause } from "@/test/seat-source-check";
import { getMonthMoneyDetail } from "./store";

/**
 * The Reports page's line-by-line money, package dives owed and returning
 * divers, read against hand-built rows in a shop of their own. June 2031 in
 * UTC is the month throughout, so nothing seeded elsewhere can wander in.
 */
const JUNE = new Date("2031-06-01T00:00:00Z");
const JULY = new Date("2031-07-01T00:00:00Z");
const MID_JUNE = new Date("2031-06-15T15:00:00Z");
const NOW = new Date("2031-08-01T00:00:00Z");
const SHOP_MONEY = { currency: "usd" as const, timeZone: "UTC" };

// Subjects only read projections; setup inserts literal rows. No commits,
// constraints, locks or payment transitions are under test in this file.
const context = fileScopedEmptyContext();
let seq = 0;

async function freshShop(db: AppDb) {
  seq += 1;
  const shop = await insertShop(db, {
    name: "Lines Shop",
    slug: `lines-shop-${seq}`,
    timezone: "UTC",
  });
  const owner = await insertPerson(db, shop.id, { fullName: "Owner Person" });
  return { shopId: shop.id, personId: owner.id };
}

async function person(db: AppDb, shopId: string, name: string) {
  const row = await insertPerson(db, shopId, { fullName: name });
  return row.id;
}

async function trip(db: AppDb, shopId: string, startsAt: Date, courseId: string | null = null) {
  const row = await insertTrip(db, shopId, {
    title: "Two-Tank Reef",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000),
    capacity: 10,
    courseId,
  });
  return row.id;
}

async function book(db: AppDb, shopId: string, tripId: string, personId: string) {
  const row = await insertBooking(db, { shopId, tripId, personId }, { status: "booked" });
  return row.id;
}

/** A paid (or part-refunded) invoice with the given lines, paid mid-June. */
async function paidOrder(
  db: AppDb,
  shop: { shopId: string; personId: string },
  lines: Array<{
    kind: NonNullable<(typeof orderLineItems.$inferInsert)["kind"]>;
    cents: number;
    quantity?: number;
    packageId?: string;
  }>,
  options: {
    refundedCents?: number;
    taxCents?: number;
    bookingId?: string;
    paidAt?: Date;
    collection?: "cash" | "card_machine";
  } = {},
) {
  seq += 1;
  const subtotal = lines.reduce((sum, line) => sum + line.cents * (line.quantity ?? 1), 0);
  const taxCents = options.taxCents ?? 0;
  const totalCents = subtotal + taxCents;
  const refundedCents = options.refundedCents ?? 0;
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.shopId,
      personId: shop.personId,
      createdByPersonId: shop.personId,
      bookingId: options.bookingId ?? null,
      status: refundedCents > 0 ? "partly_refunded" : "paid",
      refundedAt: refundedCents > 0 ? (options.paidAt ?? MID_JUNE) : null,
      currency: "usd" as const,
      totalCents,
      taxCents,
      amountPaidCents: totalCents - refundedCents,
      refundedCents,
      ...(options.collection
        ? { collection: options.collection }
        : {
            stripeAccountId: "acct_lines",
            stripeCustomerId: `cus_${seq}`,
            stripeInvoiceId: `in_lines_${seq}`,
          }),
      paidAt: options.paidAt ?? MID_JUNE,
    })
    .returning();
  if (!order) throw new Error("order insert failed");
  await db.insert(orderLineItems).values(
    lines.map((line) => ({
      shopId: shop.shopId,
      orderId: order.id,
      kind: line.kind,
      description: line.kind,
      quantity: line.quantity ?? 1,
      unitAmountCents: line.cents,
      packageId: line.packageId ?? null,
    })),
  );
  return order;
}

describe("the month's money by line", () => {
  it("nets inclusive counter receipt tax and tips before reporting retail lines", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    const order = await paidOrder(db, shop, [{ kind: "merchandise", cents: 11000 }], {
      collection: "cash",
    });
    await db
      .update(orders)
      .set({
        taxCents: 700,
        tipCents: 300,
        counterReceipt: {
          taxCents: 700,
          taxKnown: true,
          tipCents: 300,
          passThroughCents: 0,
          reference: null,
        },
      })
      .where(eq(orders.id, order.id));
    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.lines).toEqual([{ line: "retail", cents: 10000 }]);
    await db
      .update(orders)
      .set({
        status: "partly_refunded",
        refundedAt: nowDate(),
        amountPaidCents: 5500,
        refundedCents: 5500,
        taxCents: 350,
        tipCents: 150,
      })
      .where(eq(orders.id, order.id));
    const partial = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(partial.lines).toEqual([{ line: "retail", cents: 5000 }]);
  });

  it("puts each invoice line on its own line, a refund netted where it was paid", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    await paidOrder(db, shop, [
      { kind: "rental", cents: 4_000 },
      { kind: "merchandise", cents: 2_500 },
      { kind: "pass_through_fee", cents: 1_000 },
    ]);
    // A $500 course, half of it refunded, with tax on top: the line is $250.
    await paidOrder(db, shop, [{ kind: "course_fee", cents: 50_000 }], {
      taxCents: 5_000,
      refundedCents: 27_500,
    });
    // Paid in May: not June's money.
    await paidOrder(db, shop, [{ kind: "merchandise", cents: 9_900 }], {
      paidAt: new Date("2031-05-31T23:00:00Z"),
    });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.lines).toEqual([
      { line: "courses", cents: 25_000 },
      { line: "rentals", cents: 4_000 },
      { line: "retail", cents: 2_500 },
    ]);
  });

  it("bills a gear-bench job to the gear bench", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    const order = await paidOrder(db, shop, [
      { kind: "other", cents: 6_000 },
      { kind: "merchandise", cents: 1_500 },
    ]);
    const [ticket] = await db
      .insert(workOrders)
      .values({
        shopId: shop.shopId,
        personId: shop.personId,
        number: 1,
        reportedProblem: "Free-flows at depth",
      })
      .returning();
    if (!ticket) throw new Error("work order insert failed");
    await db
      .insert(workOrderBills)
      .values({ shopId: shop.shopId, workOrderId: ticket.id, orderId: order.id });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.lines).toEqual([{ line: "gearBench", cents: 7_500 }]);
  });

  it("splits a booking checkout's seat between its departure's line and Rentals", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    const course = await insertCourse(db, {
      shopId: shop.shopId,
      title: "Open Water",
      slug: "open-water",
    });
    const reef = await trip(db, shop.shopId, new Date("2031-07-04T13:00:00Z"));
    const lesson = await trip(db, shop.shopId, new Date("2031-07-05T13:00:00Z"), course.id);

    async function checkout(
      tripId: string,
      seat: { tripCents: number; gearCents: number; passThroughCents?: number },
      money: { settledTotalCents: number; taxCents: number; refundedCents?: number },
    ) {
      seq += 1;
      const diver = await person(db, shop.shopId, `Diver ${seq}`);
      const bookingId = await book(db, shop.shopId, tripId, diver);
      const totalCents = seat.tripCents + seat.gearCents + (seat.passThroughCents ?? 0);
      const [row] = await db
        .insert(checkoutsOfEitherPurpose)
        .values({
          expiresAt: new Date("2099-01-01T00:00:00Z"),
          shopId: shop.shopId,
          currency: "usd" as const,
          tripId,
          status: "completed",
          stripeAccountId: "acct_lines",
          stripeSessionId: `cs_lines_${seq}`,
          amountPerDiverCents: seat.tripCents,
          totalCents,
          passThroughCents: seat.passThroughCents ?? 0,
          taxEnabled: money.taxCents > 0,
          taxCents: money.taxCents,
          settledTotalCents: money.settledTotalCents,
          refundedCents: money.refundedCents ?? 0,
          completedAt: MID_JUNE,
        })
        .returning();
      if (!row) throw new Error("checkout insert failed");
      await db.insert(checkoutBookingsOfEitherPurpose).values({
        shopId: shop.shopId,
        checkoutId: row.id,
        bookingId,
        tripCents: seat.tripCents,
        gearCents: seat.gearCents,
        passThroughCents: seat.passThroughCents ?? 0,
        taxCents: money.taxCents,
      });
    }

    // Paid in June for a July boat: June's money, by the line it bought.
    await checkout(
      reef,
      { tripCents: 18_000, gearCents: 4_000, passThroughCents: 1_000 },
      { settledTotalCents: 24_400, taxCents: 1_400 },
    );
    // A course seat, a quarter refunded.
    await checkout(
      lesson,
      { tripCents: 40_000, gearCents: 0 },
      { settledTotalCents: 40_000, taxCents: 0, refundedCents: 10_000 },
    );

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.lines).toEqual([
      { line: "courses", cents: 30_000 },
      { line: "funDives", cents: 18_000 },
      { line: "rentals", cents: 4_000 },
    ]);
  });
});

describe("what left the month's money", () => {
  async function checkoutWith(
    db: AppDb,
    shopId: string,
    money: {
      totalCents: number;
      refundedCents?: number;
      discountOffCents?: number;
      completedAt?: Date;
    },
  ) {
    seq += 1;
    const reef = await trip(db, shopId, new Date("2031-07-04T13:00:00Z"));
    await db.insert(checkoutsOfEitherPurpose).values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId,
      currency: "usd" as const,
      tripId: reef,
      status: "completed",
      stripeAccountId: "acct_lines",
      stripeSessionId: `cs_out_${seq}`,
      amountPerDiverCents: money.totalCents,
      totalCents: money.totalCents,
      refundedCents: money.refundedCents ?? 0,
      discountOffCents: money.discountOffCents ?? null,
      completedAt: money.completedAt ?? MID_JUNE,
    });
  }

  async function payout(
    db: AppDb,
    shopId: string,
    values: { id: string; arrivalDate: Date; status?: string; feeCents?: number | null },
  ) {
    await db.insert(stripePayouts).values({
      shopId,
      stripeAccountId: "acct_lines",
      stripePayoutId: values.id,
      amountCents: 100_000,
      currency: "usd" as const,
      status: values.status ?? "paid",
      arrivalDate: values.arrivalDate,
      feeCents: values.feeCents === undefined ? 1_000 : values.feeCents,
      lastEventAt: values.arrivalDate,
    });
  }

  it("sums refunds, what the codes took off, and Stripe's fees on the month's payouts", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    await paidOrder(db, shop, [{ kind: "rental", cents: 10_000 }], { refundedCents: 2_500 });
    await checkoutWith(db, shop.shopId, { totalCents: 20_000, refundedCents: 5_000 });
    // $15 off, and 10% of $180.
    await checkoutWith(db, shop.shopId, { totalCents: 18_500, discountOffCents: 1_500 });
    await checkoutWith(db, shop.shopId, { totalCents: 18_000, discountOffCents: 1_800 });
    // May's checkout: not June's discount.
    await checkoutWith(db, shop.shopId, {
      totalCents: 18_000,
      discountOffCents: 9_000,
      completedAt: new Date("2031-05-31T12:00:00Z"),
    });
    await payout(db, shop.shopId, {
      id: "po_june_1",
      arrivalDate: new Date("2031-06-03T00:00:00Z"),
    });
    await payout(db, shop.shopId, {
      id: "po_june_2",
      arrivalDate: new Date("2031-06-10T00:00:00Z"),
      feeCents: 640,
    });
    // A failed payout's fees never reached the bank; one from July is July's.
    await payout(db, shop.shopId, {
      id: "po_june_failed",
      arrivalDate: new Date("2031-06-17T00:00:00Z"),
      status: "failed",
    });
    await payout(db, shop.shopId, { id: "po_july", arrivalDate: JULY });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.out).toEqual({
      refundedCents: 7_500,
      discountedCents: 3_300,
      stripeFeesCents: 1_640,
      disputesLostCents: 0,
    });
    expect(detail.payouts.map((row) => row.status)).toEqual(["paid", "paid", "failed"]);
  });

  it("says nothing about fees when no payout this month said what they were", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    await payout(db, shop.shopId, {
      id: "po_manual",
      arrivalDate: new Date("2031-06-03T00:00:00Z"),
      feeCents: null,
    });
    const other = await freshShop(db);
    await payout(db, other.shopId, { id: "po_other", arrivalDate: MID_JUNE });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.out).toEqual({
      refundedCents: 0,
      discountedCents: 0,
      stripeFeesCents: null,
      disputesLostCents: 0,
    });
    expect(detail.payouts).toHaveLength(1);
  });

  it("reads payouts by the UTC calendar month their arrival day falls in, not the shop's", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    // Miami's June runs 04:00Z Jun 1 to 04:00Z Jul 1. A payout due July 1
    // (UTC midnight) falls inside those bounds but is July's; one due June 1
    // falls outside them but is June's.
    const miamiJune = new Date("2031-06-01T04:00:00Z");
    const miamiJuly = new Date("2031-07-01T04:00:00Z");
    await payout(db, shop.shopId, { id: "po_june_first", arrivalDate: JUNE });
    await payout(db, shop.shopId, { id: "po_july_first", arrivalDate: JULY });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: miamiJune,
      endUtc: miamiJuly,
      now: NOW,
      shopMoney: SHOP_MONEY,
      payoutMonth: {
        year: 2031,
        month: 6,
      },
    });
    expect(detail.payouts).toHaveLength(1);
    expect(detail.payouts[0]?.arrivalDate).toEqual(JUNE);
  });
});

// Counter money carries no tax of its own, and Reports says so.
describe("money taken at the counter, tax included", () => {
  it("counts cash and card-machine money paid in the month, and no invoice", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    await paidOrder(db, shop, [{ kind: "rental", cents: 10_700 }], { collection: "cash" });
    await paidOrder(db, shop, [{ kind: "other", cents: 3_000 }], { collection: "card_machine" });
    // A Stripe invoice split its own tax out: not counter money.
    await paidOrder(db, shop, [{ kind: "rental", cents: 10_000 }], { taxCents: 700 });
    // Settled at the counter after Stripe computed its tax: the tax is already apart.
    await paidOrder(db, shop, [{ kind: "rental", cents: 10_000 }], {
      collection: "cash",
      taxCents: 700,
    });
    // Paid in May: not June's.
    await paidOrder(db, shop, [{ kind: "rental", cents: 5_000 }], {
      collection: "cash",
      paidAt: new Date("2031-05-20T12:00:00Z"),
    });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.counterTaxIncludedCents).toBe(13_700);
  });

  it("is zero in a month that took nothing at the counter", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    await paidOrder(db, shop, [{ kind: "rental", cents: 10_000 }], { taxCents: 700 });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.counterTaxIncludedCents).toBe(0);
  });
});

// The lines add up to every kind of money the month took in.
describe("money taken outside Stripe", () => {
  it("puts a staff cash mark on its departure's line, by the day it was marked", async () => {
    sourcesDisagreeBecause("one package seat is given an amount no package writes");
    const db = context.db;
    const shop = await freshShop(db);
    const course = await insertCourse(db, {
      shopId: shop.shopId,
      title: "Open Water",
      slug: "open-water",
    });
    const reef = await trip(db, shop.shopId, new Date("2031-07-04T13:00:00Z"));
    const lesson = await trip(db, shop.shopId, new Date("2031-06-20T13:00:00Z"), course.id);

    async function marked(tripId: string, values: Partial<PaymentEntrySeed> & { updatedAt: Date }) {
      seq += 1;
      const bookingId = await book(
        db,
        shop.shopId,
        tripId,
        await person(db, shop.shopId, `D${seq}`),
      );
      await db.insert(bookingPaymentEvents).values(
        paymentEntries({
          shopId: shop.shopId,
          bookingId,
          status: "paid",
          amountCents: 9_000,
          currency: "usd" as const,
          provider: null,
          ...values,
        }),
      );
    }

    await marked(reef, { updatedAt: MID_JUNE });
    await marked(lesson, { updatedAt: MID_JUNE, status: "deposit_paid", amountCents: 5_000 });
    // Marked in July: July's money.
    await marked(reef, { updatedAt: new Date("2031-07-02T09:00:00Z") });
    // Stripe's own rows reach the lines through their checkout or invoice, not here.
    const payer = await person(db, shop.shopId, "Card payer");
    const unsettled = await openSeatCheckout(db, {
      shopId: shop.shopId,
      tripId: reef,
      bookingIds: [await book(db, shop.shopId, reef, payer)],
      cents: 9_000,
      isDeposit: false,
      accountId: "acct_x",
      sessionId: "cs_x",
      paymentIntentId: "pi_x",
    });
    await marked(reef, {
      updatedAt: MID_JUNE,
      provider: "stripe",
      providerRef: "cs_x",
      receiptSource: { checkoutId: unsettled.id },
    });
    // A prepaid package dive was money when the package sold.
    await marked(reef, { updatedAt: MID_JUNE, provider: "dive_package" });
    // Waived, or refunded in full: nothing kept.
    await marked(reef, { updatedAt: MID_JUNE, status: "waived", amountCents: null });
    await marked(reef, { updatedAt: MID_JUNE, status: "refunded", amountCents: 0 });

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.lines).toEqual([
      { line: "courses", cents: 5_000 },
      { line: "funDives", cents: 9_000 },
    ]);
  });

  it("leaves June's cash in June when the card pays the rest in July", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    const reef = await trip(db, shop.shopId, new Date("2031-07-04T13:00:00Z"));
    const diver = await person(db, shop.shopId, "Cash then card");
    const bookingId = await book(db, shop.shopId, reef, diver);
    const rest = await openSeatCheckout(db, {
      shopId: shop.shopId,
      tripId: reef,
      bookingIds: [bookingId],
      cents: 6_000,
      isDeposit: false,
      accountId: "acct_rest",
      sessionId: "cs_rest",
      paymentIntentId: "pi_rest",
    });
    const seat = { shopId: shop.shopId, bookingId, currency: "usd" as const };
    const paidInJuly = { status: "paid" as const, updatedAt: new Date("2031-07-02T09:00:00Z") };
    await db.insert(bookingPaymentEvents).values(
      paymentEntries([
        { ...seat, status: "deposit_paid", amountCents: 3_000, updatedAt: MID_JUNE },
        {
          ...seat,
          ...paidInJuly,
          amountCents: 6_000,
          provider: "stripe",
          providerRef: "cs_rest",
          receiptSource: { checkoutId: rest.id },
        },
      ]).map((entry) => (entry.status === "paid" ? { ...entry, amountCents: 9_000 } : entry)),
    );
    const months = [
      { startUtc: JUNE, endUtc: JULY },
      { startUtc: JULY, endUtc: new Date("2031-08-01T00:00:00Z") },
    ];
    const lines = [];
    for (const month of months) {
      const detail = await getMonthMoneyDetail(db, {
        shopId: shop.shopId,
        ...month,
        now: NOW,
        shopMoney: SHOP_MONEY,
      });
      lines.push(detail.lines);
    }
    expect(lines).toEqual([[{ line: "funDives", cents: 3_000 }], []]);
  });

  it("adds the shop's imported history, net of its refunds, in the shop's currency only", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    async function imported(
      occurredOn: string,
      direction: "payment" | "refund",
      amountCents: number | null,
      currency: ShopCurrency | null = "usd",
    ) {
      seq += 1;
      await db.insert(importedPaymentHistory).values({
        shopId: shop.shopId,
        personId: shop.personId,
        occurredOn,
        direction,
        amountLabel: "source text",
        amountCents,
        currency: amountCents === null ? null : currency,
        dedupeKey: `lines-import-${seq}`,
        importedAt: NOW,
      });
    }
    await imported("2031-06-01", "payment", 50_000);
    await imported("2031-06-30", "refund", 10_000);
    await imported("2031-07-01", "payment", 7_700);
    await imported("2031-06-10", "payment", 3_300, "eur");
    await imported("2031-06-10", "payment", null);

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.lines).toEqual([{ line: "imported", cents: 40_000 }]);
  });
});

describe("package dives the shop still owes", () => {
  async function soldPackage(db: AppDb, shop: { shopId: string; personId: string }) {
    const [pkg] = await db
      .insert(divePackages)
      .values({ shopId: shop.shopId, name: "Ten-dive card", diveCount: 10, priceCents: 45_000 })
      .returning();
    if (!pkg) throw new Error("package insert failed");
    const order = await paidOrder(db, shop, [
      { kind: "dive_package", cents: 40_000, packageId: pkg.id },
    ]);
    const rows = await db
      .insert(divePackageEntitlements)
      .values(
        Array.from({ length: 10 }, () => ({
          shopId: shop.shopId,
          packageId: pkg.id,
          personId: shop.personId,
          orderId: order.id,
          createdAt: MID_JUNE,
        })),
      )
      .returning();
    return { pkg, order, rows };
  }

  it("counts the unused dives at the price they were bought for", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    const { rows } = await soldPackage(db, shop);
    // Three spent in June, one spent in July (still owed at the end of June),
    // and one that lapsed in June.
    // A dive is spent on a booking, so each spend names one.
    const boat = await trip(db, shop.shopId, new Date("2031-06-20T13:00:00Z"));
    const bookingId = await book(db, shop.shopId, boat, shop.personId);
    const spent = rows.slice(0, 3).map((row) => row.id);
    for (const id of spent) {
      await db
        .update(divePackageEntitlements)
        .set({ bookingId, consumedAt: new Date("2031-06-20T12:00:00Z") })
        .where(eqId(id));
    }
    await db
      .update(divePackageEntitlements)
      .set({ bookingId, consumedAt: new Date("2031-07-02T12:00:00Z") })
      .where(eqId(rows[3]?.id ?? ""));
    await db
      .update(divePackageEntitlements)
      .set({ expiresAt: new Date("2031-06-25T23:59:59Z") })
      .where(eqId(rows[4]?.id ?? ""));

    const june = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    // 10 − 3 spent − 1 lapsed = 6, at the $400 paid over 10 dives.
    expect(june.packageDivesOwed).toEqual({ dives: 6, valueCents: 24_000 });
    // May's report predates the sale.
    const may = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: new Date("2031-05-01T00:00:00Z"),
      endUtc: JUNE,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(may.packageDivesOwed).toEqual({ dives: 0, valueCents: 0 });
  });

  it("owes nothing on a package whose money went back", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    const { order } = await soldPackage(db, shop);
    await db
      .update(orders)
      .set({
        status: "refunded",
        refundedAt: nowDate(),
        amountPaidCents: 0,
        refundedCents: sql`total_cents`,
      })
      .where(eqOrder(order.id));
    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.packageDivesOwed).toEqual({ dives: 0, valueCents: 0 });
  });
});

describe("returning divers", () => {
  it("counts a diver who had been out before this month, once", async () => {
    const db = context.db;
    const shop = await freshShop(db);
    const may = await trip(db, shop.shopId, new Date("2031-05-10T13:00:00Z"));
    const juneOne = await trip(db, shop.shopId, new Date("2031-06-05T13:00:00Z"));
    const juneTwo = await trip(db, shop.shopId, new Date("2031-06-20T13:00:00Z"));
    const regular = await person(db, shop.shopId, "Rita Regular");
    const newcomer = await person(db, shop.shopId, "Nico New");
    await book(db, shop.shopId, may, regular);
    await book(db, shop.shopId, juneOne, regular);
    await book(db, shop.shopId, juneTwo, regular);
    // Two boats this month does not make a diver a returning one.
    await book(db, shop.shopId, juneOne, newcomer);
    await book(db, shop.shopId, juneTwo, newcomer);

    const detail = await getMonthMoneyDetail(db, {
      shopId: shop.shopId,
      startUtc: JUNE,
      endUtc: JULY,
      now: NOW,
      shopMoney: SHOP_MONEY,
    });
    expect(detail.divers).toEqual({ total: 2, returning: 1 });
  });
});

function eqId(id: string) {
  return eq(divePackageEntitlements.id, id);
}

function eqOrder(id: string) {
  return eq(orders.id, id);
}
