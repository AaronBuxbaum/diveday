import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getBookingReadinessDetail, listTripReadiness } from "@/db/boarding/readiness";
import {
  depositBalanceOf,
  markCheckoutPaidBySessionId,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createDivePackage } from "@/db/money/dive-packages";
import {
  applyInvoicePaid,
  createOrder,
  markOrderVoidedByInvoiceId,
  recordPaymentOnOpenOrder,
} from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { listUnfinished } from "@/db/platform/unfinished";
import {
  bookings,
  checkoutsOfEitherPurpose,
  courses,
  divePackageEntitlements,
  type OrderLineItemKind,
  orders,
  tripCreditEntries,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { getReadyPageData } from "@/features/boarding/ready";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";
import { liveSeat } from "@/test/ready-page";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const TUITION = 45_000;
const E_LEARNING = 15_000;
const COURSE = TUITION + E_LEARNING;
const DEPOSIT = 10_000;
const RENTAL = 4_000;

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let seat: string;
let staff: string;
let invoices = 0;

beforeEach(async () => {
  ctx = await checkoutContext();
  seat = ctx.bookingIds[0] as string;
  staff = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  const [course] = await ctx.db.select().from(courses).where(eq(courses.shopId, ctx.shop.id));
  if (!course) throw new Error("no course");
  await ctx.db
    .update(courses)
    .set({ priceCents: TUITION, eLearningPriceCents: E_LEARNING })
    .where(eq(courses.id, course.id));
  await ctx.db
    .update(tripsWithDeleted)
    .set({ courseId: course.id, priceCents: null, depositCents: DEPOSIT })
    .where(eq(tripsWithDeleted.id, ctx.reef.id));
  await ctx.db
    .insert(tripRequirements)
    .values({ shopId: ctx.shop.id, tripId: ctx.reef.id, requiresPayment: true })
    .onConflictDoUpdate({ target: tripRequirements.tripId, set: { requiresPayment: true } });
});

async function invoice(lines: Partial<Record<OrderLineItemKind, number>>) {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
  if (!booking) throw new Error("seat missing");
  const stripeInvoiceId = `in_extras_${++invoices}`;
  const base = fakeInvoicing();
  const created = await createOrder(
    ctx.db,
    {
      shopId: ctx.shop.id,
      personId: booking.personId,
      bookingId: seat,
      createdByPersonId: staff,
      lineItems: Object.entries(lines).map(([kind, unitAmountCents]) => ({
        kind: kind as OrderLineItemKind,
        description: kind,
        quantity: 1,
        unitAmountCents,
      })),
    },
    fakeInvoicing({
      createInvoice: async (request) => {
        const result = await base.createInvoice(request);
        return result.status === "created" ? { ...result, stripeInvoiceId } : result;
      },
    }),
  );
  if (!created.ok) throw new Error(created.reason);
  return created.order;
}

type Invoiced = Awaited<ReturnType<typeof invoice>>;

async function payOnline(order: Invoiced) {
  advanceClock();
  await applyInvoicePaid(ctx.db, {
    stripeInvoiceId: invoiceIdOf(order),
    amountPaidCents: order.totalCents,
  });
  await ctx.db
    .update(orders)
    .set({ stripePaymentIntentId: `pi_${order.id}` })
    .where(eq(orders.id, order.id));
}

async function payAtCounter(order: Invoiced) {
  advanceClock();
  const paid = await recordPaymentOnOpenOrder(
    ctx.db,
    { shopId: ctx.shop.id, orderId: order.id, actorPersonId: staff, collection: "cash" },
    fakeInvoicing(),
  );
  expect(paid).toMatchObject({ ok: true });
}

async function refund(order: Invoiced, amountRefundedCents: number) {
  advanceClock();
  await recordStripeChargeRefund(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: `pi_${order.id}`,
    chargeId: `ch_${order.id}`,
    amountRefundedCents,
    occurredAt: nowDate(),
  });
}

async function refundFails(order: Invoiced, amountCents: number) {
  advanceClock();
  await recordStripeRefundFailure(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: `pi_${order.id}`,
    refund: {
      id: `re_${order.id}`,
      amountCents,
      currency: "usd",
      status: "failed",
      failureReason: null,
    },
    occurredAt: nowDate(),
  });
}

async function payDepositOnline() {
  const started = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, [seat]),
    recordingCheckout().provider,
  );
  if (!started.ok) throw new Error(started.reason);
  advanceClock();
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: started.checkout.stripeSessionId,
    settledTotalCents: DEPOSIT,
  });
  await ctx.db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: "pi_deposit" })
    .where(eq(checkoutsOfEitherPurpose.id, started.checkout.id));
  return started.checkout;
}

async function handMark(
  status: "unpaid" | "deposit_paid" | "paid",
  amountCents: number | null = null,
) {
  advanceClock();
  await setBookingPayment(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: seat,
    status,
    amountCents,
    currency: "usd",
    method: amountCents === null ? null : "cash",
  });
}

const payment = () => getBookingPayment(ctx.db, ctx.shop.id, seat);

async function paymentBlockers() {
  const detail = await getBookingReadinessDetail(ctx.db, seat);
  if (!detail) throw new Error("no readiness");
  return detail.readiness.blockers
    .map((blocker) => blocker.code)
    .filter((code) => code.startsWith("payment"));
}

const ways = [
  ["online", payOnline],
  ["at the counter", payAtCounter],
] as const;

describe("a seat that paid only for an extra", () => {
  it.each(
    ways.flatMap(([where, pay]) =>
      (["rental", "nitrox", "e_learning_fee", "merchandise", "pass_through_fee"] as const).map(
        (kind) => [kind, where, pay] as const,
      ),
    ),
  )("still owes the payment to board after a %s invoice paid %s", async (kind, _where, pay) => {
    await pay(await invoice({ [kind]: RENTAL }));
    expect(await payment()).toMatchObject({ status: "deposit_paid", amountCents: RENTAL });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
    const row = (await listTripReadiness(ctx.db, ctx.shop.id, ctx.reef.id)).find(
      (entry) => entry.booking.id === seat,
    );
    expect(row?.paidOnlyExtras).toBe(true);
  });

  it("still owes it however large the extra", async () => {
    await payOnline(await invoice({ rental: COURSE * 2 }));
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("still owes it while a fare invoice is open, and after that invoice is voided", async () => {
    await payOnline(await invoice({ rental: RENTAL }));
    const fare = await invoice({ course_fee: TUITION });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
    await markOrderVoidedByInvoiceId(ctx.db, invoiceIdOf(fare));
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("still owes it after part of the extra is refunded", async () => {
    const extra = await invoice({ rental: RENTAL });
    await payOnline(extra);
    await refund(extra, 1_000);
    expect(await payment()).toMatchObject({ status: "partly_refunded" });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("still owes it when the extra's refund fails", async () => {
    const extra = await invoice({ rental: RENTAL });
    await payOnline(extra);
    await refund(extra, RENTAL);
    expect(await paymentBlockers()).toEqual(["payment_refunded"]);
    await refundFails(extra, RENTAL);
    expect(await payment()).toMatchObject({ status: "deposit_paid", amountCents: RENTAL });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("is not restored to paid by a mark the desk had already taken back", async () => {
    await handMark("paid");
    await handMark("unpaid");
    const extra = await invoice({ rental: RENTAL });
    await payOnline(extra);
    await refund(extra, RENTAL);
    await refundFails(extra, RENTAL);
    expect(await payment()).toMatchObject({ status: "deposit_paid" });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("owes it again once the fare invoice is refunded and only the rental is left", async () => {
    const fare = await invoice({ course_fee: COURSE });
    await payOnline(fare);
    await payOnline(await invoice({ rental: RENTAL }));
    expect(await paymentBlockers()).toEqual([]);
    await refund(fare, COURSE);
    expect(await payment()).toMatchObject({ status: "partly_refunded", amountCents: RENTAL });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("owes it again once the deposit checkout is refunded and only the rental is left", async () => {
    const deposit = await payDepositOnline();
    await payOnline(await invoice({ rental: RENTAL }));
    advanceClock();
    await recordStripeChargeRefund(ctx.db, {
      stripeAccountId: deposit.stripeAccountId,
      paymentIntentId: "pi_deposit",
      chargeId: "ch_deposit",
      amountRefundedCents: DEPOSIT,
      occurredAt: nowDate(),
    });
    expect(await payment()).toMatchObject({ amountCents: RENTAL });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("still owes it on a departure with no price", async () => {
    await ctx.db
      .update(tripsWithDeleted)
      .set({ courseId: null, priceCents: null })
      .where(eq(tripsWithDeleted.id, ctx.reef.id));
    await payOnline(await invoice({ rental: RENTAL }));
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it.each([
    ["the e-learning is the only part priced", E_LEARNING],
    ["neither part is priced", null],
  ])("still owes it after e-learning alone on a course where %s", async (_priced, eLearning) => {
    await ctx.db
      .update(courses)
      .set({ priceCents: null, eLearningPriceCents: eLearning })
      .where(eq(courses.shopId, ctx.shop.id));
    await payOnline(await invoice({ e_learning_fee: E_LEARNING }));
    expect(await payment()).toMatchObject({ status: "deposit_paid" });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
    await payOnline(await invoice({ course_fee: TUITION }));
    expect(await payment()).toMatchObject({ status: "paid" });
    expect(await paymentBlockers()).toEqual([]);
  });

  it("is not called a deposit when the shop cancels the departure and owes it back", async () => {
    await payOnline(await invoice({ rental: RENTAL }));
    await ctx.db
      .update(tripsWithDeleted)
      .set({ status: "cancelled", cancelledAt: nowDate() })
      .where(eq(tripsWithDeleted.id, ctx.reef.id));
    const owed = await listUnfinished(ctx.db, ctx.shop.id, "shop_cancellation_refund");
    expect(owed.find((row) => row.bookingId === seat)).toMatchObject({
      depositOnly: false,
      amountCents: RENTAL,
    });
  });

  it("tells the diver the fare is unpaid, and offers what is left of it", async () => {
    await payOnline(await invoice({ e_learning_fee: E_LEARNING }));
    const page = liveSeat(await getReadyPageData(ctx.db, seat));
    expect(page.paymentSettled).toBe(false);
    expect(page.payableBalanceCents).toBe(TUITION);
    expect(page.depositBalanceCents).toBe(TUITION);
    expect(await depositBalanceOf(ctx.db, ctx.shop.id, seat)).toMatchObject({
      balanceCents: TUITION,
    });
  });
});

describe("any money toward the fare clears the check beside an extra", () => {
  beforeEach(async () => {
    await payOnline(await invoice({ rental: RENTAL }));
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it.each(ways)("a deposit invoice of one cent, paid %s", async (_where, pay) => {
    await pay(await invoice({ deposit: 1 }));
    expect(await paymentBlockers()).toEqual([]);
  });

  it("one invoice that mixes a trip fee with an extra", async () => {
    await payOnline(await invoice({ trip_fee: 500, nitrox: 2_000 }));
    expect(await paymentBlockers()).toEqual([]);
  });

  it("a small cash deposit recorded at the desk", async () => {
    const current = await payment();
    advanceClock();
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "deposit_paid",
      amountCents: RENTAL + 100,
      manualHeldCents: 100,
      currency: "usd",
      method: "cash",
      provider: "mixed",
      providerRef: current?.providerRef,
    });
    expect(await paymentBlockers()).toEqual([]);
  });

  it("the desk marking the seat paid with the rest written off, even after the extra is part refunded", async () => {
    const current = await payment();
    const [extra] = await ctx.db
      .select()
      .from(orders)
      .where(eq(orders.stripeInvoiceId, current?.providerRef ?? ""));
    if (!extra) throw new Error("no extra");
    advanceClock();
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "paid",
      amountCents: RENTAL,
      manualHeldCents: 0,
      currency: "usd",
      provider: "stripe",
      providerRef: current?.providerRef,
    });
    expect(await paymentBlockers()).toEqual([]);
    await refund(extra, 1_000);
    expect(await payment()).toMatchObject({ status: "partly_refunded" });
    expect(await paymentBlockers()).toEqual([]);
  });
});

describe("a seat covered without money clears the check beside a part-refunded extra", () => {
  let extra: Invoiced;
  let diver: string;

  beforeEach(async () => {
    extra = await invoice({ rental: RENTAL });
    if (!extra.personId) throw new Error("no diver on the invoice");
    diver = extra.personId;
    await payOnline(extra);
    await refund(extra, 1_000);
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });

  it("by a package dive", async () => {
    const diverPackage = await createDivePackage(ctx.db, {
      shopId: ctx.shop.id,
      name: "Five dives",
      diveCount: 5,
      priceCents: 20_000,
      scope: "all",
      validUntil: null,
    });
    if (!diverPackage) throw new Error("no package");
    await ctx.db.insert(divePackageEntitlements).values({
      shopId: ctx.shop.id,
      packageId: diverPackage.id,
      personId: diver,
      orderId: extra.id,
      bookingId: seat,
      consumedAt: nowDate(),
    });
    expect(await paymentBlockers()).toEqual([]);
  });

  it("by trip credit, until the credit is given back", async () => {
    const credit = {
      shopId: ctx.shop.id,
      personId: diver,
      currency: "usd" as const,
      amountCents: COURSE,
      bookingId: seat,
      actorPersonId: staff,
    };
    const redeemed = randomUUID();
    await ctx.db.insert(tripCreditEntries).values({ ...credit, id: redeemed, kind: "redeem" });
    expect(await paymentBlockers()).toEqual([]);
    await ctx.db
      .insert(tripCreditEntries)
      .values({ ...credit, id: randomUUID(), kind: "restore", restoresEntryId: redeemed });
    expect(await paymentBlockers()).toEqual(["payment_due"]);
  });
});

describe("a real deposit clears the check as it did", () => {
  it.each(ways)("cash with an extra paid %s after it", async (_where, pay) => {
    await handMark("deposit_paid", 100);
    expect(await paymentBlockers()).toEqual([]);
    await pay(await invoice({ rental: RENTAL }));
    expect(await paymentBlockers()).toEqual([]);
  });

  it("with no amount recorded", async () => {
    await handMark("deposit_paid");
    expect(await paymentBlockers()).toEqual([]);
    await payOnline(await invoice({ rental: RENTAL }));
    expect(await paymentBlockers()).toEqual([]);
  });

  it("taken online, and still held after the whole extra is refunded", async () => {
    await payDepositOnline();
    const extra = await invoice({ rental: RENTAL });
    await payOnline(extra);
    expect(await paymentBlockers()).toEqual([]);
    await refund(extra, RENTAL);
    expect(await payment()).toMatchObject({ status: "partly_refunded", amountCents: DEPOSIT });
    expect(await paymentBlockers()).toEqual([]);
  });

  it("on an invoice whose refund may have been for the extra beside it", async () => {
    const both = await invoice({ deposit: 1_000, rental: RENTAL });
    await payOnline(both);
    await refund(both, RENTAL);
    expect(await payment()).toMatchObject({ status: "partly_refunded", amountCents: 1_000 });
    expect(await paymentBlockers()).toEqual([]);
  });
});
