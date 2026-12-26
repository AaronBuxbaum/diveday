import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { type PaymentEntrySeed, paymentEntries, setSeatSource } from "@/db/money/payments";
import {
  bookingPaymentEvents,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  importedPaymentHistory,
  orders,
  type PaymentStatus,
} from "@/db/schema/index";
import { deleteTrip, getTripRoster } from "@/db/trips/trips";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import type { ShopCurrency } from "@/lib/money/money";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { anOrder } from "@/test/diver-money";
import { insertBooking, insertPerson, insertTrip, insertWaiverRecord } from "@/test/rows";
import { insertTip } from "@/test/tips";
import { summarizeMonth } from "./rules";
import { getMonthlyReport } from "./store";

const ctx = fileScopedShopContext();

type BookingStatus = "booked" | "cancelled" | "no_show";
type TripStatus = "scheduled" | "cancelled";

let seq = 0;

async function makePerson(db: AppDb, shopId: string, name: string): Promise<string> {
  const row = await insertPerson(db, shopId, { fullName: name });
  return row.id;
}

async function addImportedFinancialHistory(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    occurredOn: string;
    direction: "payment" | "refund" | "unknown";
    amountCents: number | null;
    currency: ShopCurrency | null;
  },
): Promise<void> {
  seq += 1;
  await db.insert(importedPaymentHistory).values({
    shopId: input.shopId,
    personId: input.personId,
    occurredOn: input.occurredOn,
    direction: input.direction,
    title: `Imported source ${seq}`,
    statusLabel: input.direction === "payment" ? "Settled" : "Refunded",
    amountLabel: input.amountCents === null ? "unknown amount" : `$${input.amountCents / 100}`,
    amountCents: input.amountCents,
    currency: input.currency,
    sourceLabel: "Prior shop",
    dedupeKey: `imported-${seq}`,
    importedAt: new Date("2026-06-01T00:00:00Z"),
  });
}

async function makeTrip(
  db: AppDb,
  shopId: string,
  startsAt: Date,
  capacity: number,
  title = "Trip",
  status: TripStatus = "scheduled",
): Promise<string> {
  const row = await insertTrip(db, shopId, {
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000),
    capacity,
    ...(status === "cancelled" ? calledOffColumns() : {}),
  });
  return row.id;
}

async function makeBooking(
  db: AppDb,
  shopId: string,
  tripId: string,
  personId: string,
  status: BookingStatus = "booked",
): Promise<string> {
  const row = await insertBooking(db, { shopId, tripId, personId }, { status });
  return row.id;
}

/** The booking's current payment row — one per booking (paid / deposit_paid / …). */
async function pay(
  db: AppDb,
  shopId: string,
  bookingId: string,
  status: PaymentStatus,
  amountCents: number,
  source: Pick<PaymentEntrySeed, "provider" | "providerRef" | "receiptSource"> = {},
): Promise<void> {
  await db.insert(bookingPaymentEvents).values(
    paymentEntries({
      shopId,
      bookingId,
      status,
      amountCents,
      currency: "usd" as const,
      ...source,
    }),
  );
}

async function payRestInCash(db: AppDb, shopId: string, bookingId: string, cents: number) {
  await setSeatSource(db, {
    shopId,
    bookingId,
    status: "paid",
    currency: "usd",
    source: { from: "hand", holds: cents },
    method: "cash",
  });
}

/**
 * A completed deposit checkout covering one booking, and the entry it left on
 * the seat. `gearCents` is that diver's rental gear, charged on the
 * same session; `settledTotalCents` is what Stripe actually collected for it
 * (null = no settled figure, as on any row predating that column).
 */
async function makeDepositCheckout(
  db: AppDb,
  shopId: string,
  tripId: string,
  bookingId: string,
  perDiverCents: number,
  options: {
    gearCents?: number;
    settledTotalCents?: number;
    taxCents?: number;
    passThroughCents?: number;
  } = {},
): Promise<void> {
  seq += 1;
  const gearCents = options.gearCents ?? 0;
  const passThroughCents = options.passThroughCents ?? 0;
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId,
      currency: "usd" as const,
      tripId,
      status: "completed",
      completedAt: nowDate(),
      isDeposit: true,
      stripeAccountId: "acct_test",
      stripeSessionId: `cs_${seq}`,
      amountPerDiverCents: perDiverCents,
      totalCents: perDiverCents + gearCents + passThroughCents,
      passThroughCents,
      taxEnabled: options.taxCents !== undefined,
      taxCents: options.taxCents,
      settledTotalCents: options.settledTotalCents ?? null,
    })
    .returning();
  if (!checkout) throw new Error("failed to insert checkout");
  await db.insert(checkoutBookingsOfEitherPurpose).values({
    shopId,
    checkoutId: checkout.id,
    bookingId,
    gearCents,
    passThroughCents,
    taxCents: options.taxCents,
  });
  await pay(
    db,
    shopId,
    bookingId,
    "deposit_paid",
    checkout.settledTotalCents ?? checkout.totalCents,
    {
      provider: "stripe",
      providerRef: checkout.stripeSessionId,
      receiptSource: { checkoutId: checkout.id },
    },
  );
}

/**
 * A post-trip tip on one booking. `paid` by default — the only state that is
 * money the shop actually has.
 */
async function makeTip(
  db: AppDb,
  shopId: string,
  bookingId: string,
  amountCents: number,
  status: "pending" | "paid" | "expired" = "paid",
): Promise<void> {
  seq += 1;
  await insertTip(db, {
    shopId,
    bookingId,
    status,
    stripeAccountId: "acct_test",
    stripeSessionId: `cs_tip_${seq}`,
    currency: "usd" as const,
    amountCents,
    completedAt: status === "paid" ? new Date("2026-06-11T00:00:00Z") : null,
  });
}

async function completeWaiverFor(
  db: AppDb,
  shopId: string,
  bookingId: string,
  personId: string,
  opts: { superseded?: boolean; token: string } = { token: "t" },
): Promise<void> {
  const template = await getCurrentWaiverTemplate(db, shopId);
  if (!template) throw new Error("seeded shop is missing a waiver template");
  await insertWaiverRecord(db, {
    shopId,
    bookingId,
    personId,
    templateId: template.id,
    templateTitle: template.title,
    templateVersion: template.version,
    templateBody: template.body,
    status: "completed",
    signedAt: new Date("2026-06-05T00:00:00Z"),
    consentedAt: new Date("2026-06-05T00:00:00Z"),
    signatureMethod: "typed_consent",
    completedAt: new Date("2026-06-05T00:00:00Z"),
    supersededAt: opts.superseded ? new Date("2026-06-06T00:00:00Z") : null,
  });
}

const JUNE_START = new Date("2026-06-01T00:00:00Z");
const JULY_START = new Date("2026-07-01T00:00:00Z");

describe("getMonthlyReport", () => {
  it("separates verified Stripe Tax from net revenue", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Taxed Tessa");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const booking = await makeBooking(db, shop.id, trip, diver);
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId: trip,
        status: "completed",
        completedAt: nowDate(),
        stripeAccountId: "acct_test",
        stripeSessionId: "cs_taxed",
        currency: "usd" as const,
        amountPerDiverCents: 18_000,
        totalCents: 18_000,
        taxEnabled: true,
        taxCents: 1_800,
        settledTotalCents: 19_800,
      })
      .returning();
    if (!checkout) throw new Error("failed to insert taxed checkout");
    await db.insert(checkoutBookingsOfEitherPurpose).values({
      shopId: shop.id,
      checkoutId: checkout.id,
      bookingId: booking,
      tripCents: 18_000,
      taxCents: 1_800,
    });
    await pay(db, shop.id, booking, "paid", 19_800, {
      provider: "stripe",
      providerRef: "cs_taxed",
      receiptSource: { checkoutId: checkout.id },
    });

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report).toMatchObject({ revenueCents: 18_000, taxCents: 1_800 });
    expect(summarizeMonth(report).taxCents).toBe(1_800);
  });

  it("buckets by departure, excludes cancellations, and sums cumulative collected money", async () => {
    const { db, shop } = ctx;

    const divers: string[] = [];
    for (let i = 0; i < 8; i++) divers.push(await makePerson(db, shop.id, `Diver ${i}`));

    // Trip A (June, 10 seats): 3 active bookings, 1 cancelled booking (not counted).
    const a = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const a0 = await makeBooking(db, shop.id, a, divers[0]);
    const a1 = await makeBooking(db, shop.id, a, divers[1]);
    const a2 = await makeBooking(db, shop.id, a, divers[2]);
    await makeBooking(db, shop.id, a, divers[3], "cancelled");

    // Trip B (June, 6 seats): 6 active bookings — a sold-out boat.
    const b = await makeTrip(db, shop.id, new Date("2026-06-20T12:00:00Z"), 6, "Wreck");
    const bBookings: string[] = [];
    for (let i = 0; i < 6; i++) bBookings.push(await makeBooking(db, shop.id, b, divers[i]));

    // Trip C (May, out of window) and Trip D (June but CANCELLED): neither counts.
    const c = await makeTrip(db, shop.id, new Date("2026-05-15T12:00:00Z"), 8, "May trip");
    const c0 = await makeBooking(db, shop.id, c, divers[0]);
    const d = await makeTrip(
      db,
      shop.id,
      new Date("2026-06-14T12:00:00Z"),
      8,
      "Scrubbed",
      "cancelled",
    );
    const d0 = await makeBooking(db, shop.id, d, divers[4]);

    await pay(db, shop.id, a0, "paid", 18_000);
    await makeDepositCheckout(db, shop.id, a, a1, 6_000, {
      gearCents: 1_000,
      settledTotalCents: 6_300,
    });
    await payRestInCash(db, shop.id, a1, 12_000);
    await pay(db, shop.id, a2, "paid", 5_000);
    await pay(db, shop.id, bBookings[0], "paid", 20_000);
    await pay(db, shop.id, c0, "paid", 99_999);
    await pay(db, shop.id, d0, "paid", 55_555);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);

    // Only the two live June trips — never the May one, never the cancelled one.
    expect(report.trips.map((t) => t.title).sort()).toEqual(["Reef", "Wreck"]);
    expect(report.trips.find((t) => t.title === "Reef")).toMatchObject({
      capacity: 10,
      activeBookings: 3,
    });
    expect(report.trips.find((t) => t.title === "Wreck")).toMatchObject({
      capacity: 6,
      activeBookings: 6,
    });

    // 18000 + (6300 deposit + 12000 balance) + 5000 + 20000; May and cancelled excluded.
    expect(report.revenueCents).toBe(61_300);

    const summary = summarizeMonth(report);
    expect(summary.tripCount).toBe(2);
    expect(summary.seatsOffered).toBe(16);
    expect(summary.seatsBooked).toBe(9);
  });

  /**
   * A released seat leaves the commercial measure and stays on the roster.
   *
   * Since the counter gained a writer for `no_show` the two
   * numbers answer genuinely different questions: fill rate counts seats that
   * earned, so a seat the shop released is a seat it can sell again and no
   * longer one of them, while the manifest keeps the name because the crew have
   * to account for it at roll call. This module holds its own
   * `ACTIVE_BOOKING_STATUSES` rather than importing `seatIsHeld` — a revenue
   * metric should not silently follow a change to what holds a seat — and two
   * identical rules in two files is exactly the drift worth pinning.
   */
  it("drops a released seat from fill rate and keeps it on the roster", async () => {
    const { db, shop } = ctx;
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 4, "Reef");
    const stayed = await makePerson(db, shop.id, "Nadia Okonkwo");
    const missed = await makePerson(db, shop.id, "Tomas Rivera");
    await makeBooking(db, shop.id, trip, stayed);
    const released = await makeBooking(db, shop.id, trip, missed, "no_show");

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.trips.find((t) => t.title === "Reef")).toMatchObject({
      capacity: 4,
      activeBookings: 1,
    });
    expect(summarizeMonth(report).fillRate).toBe(0.25);

    const roster = await getTripRoster(db, shop.id, trip);
    expect(roster.map((row) => row.booking.id)).toContain(released);
  });

  it("takes a deposit's pass-through fee and tax off a seat its balance has since paid", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Taxed Tomas");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const booking = await makeBooking(db, shop.id, trip, diver);
    // Asked 6000 deposit + a 1000 park fee, pre-tax. Stripe collected all of it
    // plus 700 of tax: settled 7700, of which 700 is tax.
    await makeDepositCheckout(db, shop.id, trip, booking, 6_000, {
      passThroughCents: 1_000,
      settledTotalCents: 7_700,
      taxCents: 700,
    });
    await payRestInCash(db, shop.id, booking, 12_000);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);

    expect(report.passThroughCents).toBe(1_000);
    expect(report.taxCents).toBe(700);
    // 12000 balance + 7700 deposit − 700 tax − 1000 levy.
    expect(report.revenueCents).toBe(18_000);
  });

  it("takes the whole pass-through fee off a discounted deposit, since no promotion discounts it", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Halved Hana");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const booking = await makeBooking(db, shop.id, trip, diver);
    // Asked 8000 pre-tax; Stripe collected 4000 pre-tax plus 400 tax = 4400.
    await makeDepositCheckout(db, shop.id, trip, booking, 6_000, {
      passThroughCents: 2_000,
      settledTotalCents: 4_400,
      taxCents: 400,
    });
    await payRestInCash(db, shop.id, booking, 12_000);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);

    expect(report.passThroughCents).toBe(2_000);
    expect(report.revenueCents).toBe(4_400 + 12_000 - 400 - 2_000);
  });

  it("takes the fee off a deposit whose checkout never recorded a settled figure", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Historical Hana");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const booking = await makeBooking(db, shop.id, trip, diver);
    await makeDepositCheckout(db, shop.id, trip, booking, 6_000, { passThroughCents: 500 });
    await payRestInCash(db, shop.id, booking, 12_000);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report).toMatchObject({ revenueCents: 12_000 + 6_000, passThroughCents: 500 });
  });

  it("counts a waiver signed once as covering that diver's every booking (sign-once)", async () => {
    const { db, shop } = ctx;

    const divers: string[] = [];
    for (let i = 0; i < 8; i++) divers.push(await makePerson(db, shop.id, `Diver ${i}`));

    // Trip A: divers 0, 1, 2. Trip B: divers 0, 1, 3, 4, 5, 6 (note: not diver 2).
    const a = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const a0 = await makeBooking(db, shop.id, a, divers[0]);
    const a1 = await makeBooking(db, shop.id, a, divers[1]);
    await makeBooking(db, shop.id, a, divers[2]);

    const b = await makeTrip(db, shop.id, new Date("2026-06-20T12:00:00Z"), 6, "Wreck");
    const bDivers = [0, 1, 3, 4, 5, 6];
    const bBookings: Record<number, string> = {};
    for (const i of bDivers) bBookings[i] = await makeBooking(db, shop.id, b, divers[i]);

    // Diver 0 signed only on their B booking — it must still cover a0 on trip A.
    await completeWaiverFor(db, shop.id, bBookings[0], divers[0], { token: "d0-onB" });
    // Diver 1 signed on their A booking — must cover their B booking too.
    await completeWaiverFor(db, shop.id, a1, divers[1], { token: "d1-onA" });
    // Divers 3–6 signed on their own B bookings.
    for (const i of [3, 4, 5, 6]) {
      await completeWaiverFor(db, shop.id, bBookings[i], divers[i], { token: `d${i}` });
    }
    // Diver 2's only release is superseded — it must not count on trip A.
    await completeWaiverFor(db, shop.id, a0, divers[2], { token: "d2-old", superseded: true });

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    const reef = report.trips.find((t) => t.title === "Reef");
    const wreck = report.trips.find((t) => t.title === "Wreck");
    // A: divers 0 (via B) and 1 (via A) covered; diver 2 only superseded → 2 of 3.
    expect(reef).toMatchObject({ activeBookings: 3, waiverComplete: 2 });
    // B: all six carry a current release, five of them signed on a different booking.
    expect(wreck).toMatchObject({ activeBookings: 6, waiverComplete: 6 });

    const summary = summarizeMonth(report);
    expect(summary.waiverComplete).toBe(8);
  });

  it("keeps an empty trip in the denominator with a zero booking count", async () => {
    const { db, shop } = ctx;
    await makeTrip(db, shop.id, new Date("2026-06-12T12:00:00Z"), 12, "Empty June boat");

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    const empty = report.trips.find((t) => t.title === "Empty June boat");
    expect(empty).toMatchObject({ capacity: 12, activeBookings: 0, waiverComplete: 0 });
  });

  // **Why the money queries carry no the `trips` view**. They reach
  // `trips` through `bookings`, and `deleteTrip` refuses any departure that has
  // ever held a booking, so a deleted departure has no money to contribute.
  // The test pins that refusal rather than a zero sum: a sum over a deleted
  // empty trip is zero whatever the queries do, and would keep passing the day
  // the guard softened — the only day the revenue could start disagreeing with
  // the seats.
  it("cannot delete a departure that carries money, so revenue and seats read the same boats", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Paid Diver");
    const leaver = await makePerson(db, shop.id, "Cancelled Diver");
    const paidTrip = await makeTrip(db, shop.id, new Date("2026-06-14T12:00:00Z"), 8, "Paid boat");
    const paid = await makeBooking(db, shop.id, paidTrip, diver);
    await pay(db, shop.id, paid, "paid", 12_000);
    const cancelledTrip = await makeTrip(
      db,
      shop.id,
      new Date("2026-06-15T12:00:00Z"),
      8,
      "Cancelled-seat boat",
    );
    const cancelled = await makeBooking(db, shop.id, cancelledTrip, leaver, "cancelled");
    await pay(db, shop.id, cancelled, "deposit_paid", 4_000);

    expect(await deleteTrip(db, shop.id, paidTrip)).toEqual({ ok: false, reason: "has_roster" });
    expect(await deleteTrip(db, shop.id, cancelledTrip)).toEqual({
      ok: false,
      reason: "has_roster",
    });

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.trips.find((t) => t.title === "Paid boat")).toMatchObject({ activeBookings: 1 });
    expect(report.trips.some((t) => t.title === "Cancelled-seat boat")).toBe(true);
  });

  it("counts an order paid at the counter in the month it was paid, and drops it once void", async () => {
    // A counter rental belongs to no booking, so no departure names it: it is
    // anchored to `paid_at` (ADR 20261009-counter-payments).
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Counter Cora");
    const before = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    const counterOrder = (paidAt: Date, amountPaidCents: number, status: "paid" | "void") => ({
      shopId: shop.id,
      personId: diver,
      createdByPersonId: diver,
      status,
      collection: "cash" as const,
      currency: "usd" as const,
      totalCents: 4_500,
      amountPaidCents,
      paidAt,
      voidedAt: status === "void" ? paidAt : null,
      finalizedAt: paidAt,
    });
    await db
      .insert(orders)
      .values([
        counterOrder(new Date("2026-06-12T15:00:00Z"), 4_500, "paid"),
        counterOrder(new Date("2026-06-13T15:00:00Z"), 0, "void"),
        counterOrder(new Date("2026-07-02T15:00:00Z"), 4_500, "paid"),
      ]);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.revenueCents - before.revenueCents).toBe(4_500);
    expect(report.taxCents).toBe(before.taxCents);
  });

  it.each([
    ["paid", 9_500, 9_500],
    ["partly_refunded", 6_000, 6_000],
    ["refunded", 0, 0],
    ["void", 9_500, 0],
    ["open", 9_500, 0],
    ["uncollectible", 9_500, 0],
  ] as const)(
    "counts a %s order holding %s as %s, on a seat or off one",
    async (status, held, counted) => {
      const { db, shop } = ctx;
      const diver = await makePerson(db, shop.id, "Order Otto");
      const paidAt = new Date("2026-06-12T15:00:00Z");
      const trip = await insertTrip(db, shop.id, { title: "Order boat", startsAt: paidAt });
      const seat = await insertBooking(
        db,
        { shopId: shop.id, tripId: trip.id, personId: diver },
        { status: "booked" },
      );
      const before = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
      const orderFor = (bookingId: string | null) => {
        const id = randomUUID();
        return anOrder({
          id,
          shopId: shop.id,
          personId: diver,
          createdByPersonId: diver,
          bookingId,
          status,
          amountPaidCents: held,
          paidAt,
          stripeInvoiceId: `in_${id}`,
          stripePaymentIntentId: `pi_${id}`,
        });
      };
      await db.insert(orders).values([orderFor(seat.id), orderFor(null)]);

      const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
      expect(report.revenueCents - before.revenueCents).toBe(2 * counted);
    },
  );

  it("is scoped to the shop and reports zeroes for a month with no trips", async () => {
    const { db, shop } = ctx;
    const report = await getMonthlyReport(
      db,
      shop.id,
      new Date("2020-01-01T00:00:00Z"),
      new Date("2020-02-01T00:00:00Z"),
    );
    expect(report.trips).toEqual([]);
    expect(report.revenueCents).toBe(0);
  });

  it("adds only clear, matching-currency imported payments and refunds to net revenue", async () => {
    const { db, shop } = ctx;
    const person = await makePerson(db, shop.id, "Imported Rosa");
    const before = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START, {
      currency: "usd" as const,
      timeZone: "UTC",
    });

    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2026-06-02",
      direction: "payment",
      amountCents: 12_000,
      currency: "usd" as const,
    });
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2026-06-03",
      direction: "refund",
      amountCents: 2_000,
      currency: "usd" as const,
    });
    // All of these stay visible in Orders, but none belongs in this aggregate:
    // unknown direction, a different currency, and a source day outside June.
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2026-06-04",
      direction: "unknown",
      amountCents: 9_999,
      currency: "usd" as const,
    });
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2026-06-05",
      direction: "payment",
      amountCents: 8_888,
      currency: "eur" as const,
    });
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2026-05-31",
      direction: "payment",
      amountCents: 7_777,
      currency: "usd" as const,
    });

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START, {
      currency: "usd" as const,
      timeZone: "UTC",
    });
    expect(report.revenueCents).toBe(before.revenueCents + 10_000);
    expect(report).toMatchObject({
      importedPaymentCents: 12_000,
      importedRefundCents: 2_000,
      importedFinancialRecordCount: 2,
    });
  });

  /**
   * Tips are the last Stripe-vs-Reports divergence (PAY-M2). They are reported
   * as their own figure, anchored to the trip that earned them, and never
   * folded into `revenueCents` — a tip is its own Stripe charge, 100% to the
   * shop, and never touches the booking payment gate.
   */
  describe("tips", () => {
    it("sums settled tips on the month's trips as their own figure, leaving revenue alone", async () => {
      const { db, shop } = ctx;
      const diver = await makePerson(db, shop.id, "Tipper Tess");
      const other = await makePerson(db, shop.id, "Tipper Tom");
      const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
      const booking = await makeBooking(db, shop.id, trip, diver);
      const second = await makeBooking(db, shop.id, trip, other);
      await pay(db, shop.id, booking, "paid", 18_000);
      await makeTip(db, shop.id, booking, 2_000);
      await makeTip(db, shop.id, second, 1_500);

      const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
      expect(report.tipsCents).toBe(3_500);
      expect(report.tipCount).toBe(2);
      // The fare and the gratuity stay separate numbers.
      expect(report.revenueCents).toBe(18_000);
      expect(summarizeMonth(report).tipsCents).toBe(3_500);
    });

    it("counts only tips Stripe actually settled — a pending or expired session is money nobody has", async () => {
      const { db, shop } = ctx;
      const diver = await makePerson(db, shop.id, "Tipper Tess");
      const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
      const booking = await makeBooking(db, shop.id, trip, diver);
      await makeTip(db, shop.id, booking, 2_000, "paid");
      await makeTip(db, shop.id, booking, 9_900, "pending");
      await makeTip(db, shop.id, booking, 8_800, "expired");

      const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
      expect(report.tipsCents).toBe(2_000);
      expect(report.tipCount).toBe(1);
    });

    it("buckets a tip by the trip's departure month, and never counts a canceled boat's", async () => {
      const { db, shop } = ctx;
      const diver = await makePerson(db, shop.id, "Tipper Tess");
      const june = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "June reef");
      const may = await makeTrip(db, shop.id, new Date("2026-05-10T12:00:00Z"), 10, "May reef");
      const scrubbed = await makeTrip(
        db,
        shop.id,
        new Date("2026-06-14T12:00:00Z"),
        10,
        "Scrubbed",
        "cancelled",
      );
      await makeTip(db, shop.id, await makeBooking(db, shop.id, june, diver), 2_000);
      await makeTip(db, shop.id, await makeBooking(db, shop.id, may, diver), 5_000);
      await makeTip(db, shop.id, await makeBooking(db, shop.id, scrubbed, diver), 7_000);

      const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
      expect(report.tipsCents).toBe(2_000);
      expect(report.tipCount).toBe(1);
    });

    it("reports zero for a month with no tips rather than leaving the figure absent", async () => {
      const { db, shop } = ctx;
      const diver = await makePerson(db, shop.id, "Diver X");
      const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
      await pay(db, shop.id, await makeBooking(db, shop.id, trip, diver), "paid", 18_000);

      const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
      expect(report.tipsCents).toBe(0);
      expect(report.tipCount).toBe(0);
    });
  });
});
