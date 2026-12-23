import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getBookingReadinessDetail } from "@/db/boarding/readiness";
import {
  depositBalanceOf,
  markCheckoutPaidBySessionId,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { applyInvoicePaid, createOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import {
  bookings,
  courses,
  type OrderLineItemKind,
  orders,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { getReadyPageData } from "@/features/boarding/ready";
import { getOrderBookingContext } from "@/features/money/order-booking";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import { firstRow, mustExist } from "@/lib/platform/must-exist";
import { keysOf } from "@/lib/platform/typed-record";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";
import { liveSeat } from "@/test/ready-page";
import { setBookingPayment } from "@/test/seat-payment";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const TUITION = 45_000;
const E_LEARNING = 15_000;
const COURSE = TUITION + E_LEARNING;
const DEPOSIT = 10_000;

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let seat: string;
let staff: string;
let invoices = 0;

beforeEach(async () => {
  ctx = await checkoutContext();
  seat = firstRow(ctx.bookingIds, "seat");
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
});

async function openDeposit() {
  const started = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, [seat]),
    recordingCheckout().provider,
  );
  if (!started.ok) throw new Error(started.reason);
  return started.checkout.stripeSessionId;
}

async function settleDeposit(sessionId: string) {
  advanceClock();
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: sessionId,
    settledTotalCents: DEPOSIT,
  });
}

const payDeposit = async () => settleDeposit(await openDeposit());

async function invoice(lines: Partial<Record<OrderLineItemKind, number>>) {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
  if (!booking) throw new Error("seat missing");
  const stripeInvoiceId = `in_fare_${++invoices}`;
  const base = fakeInvoicing();
  const created = await createOrder(
    ctx.db,
    {
      shopId: ctx.shop.id,
      personId: booking.personId,
      bookingId: seat,
      createdByPersonId: staff,
      lineItems: keysOf(lines).map((kind) => ({
        kind,
        description: kind,
        quantity: 1,
        unitAmountCents: mustExist(lines[kind], kind),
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

async function handDeposit(amountCents: number | null) {
  advanceClock();
  await setBookingPayment(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: seat,
    status: "deposit_paid",
    amountCents,
    currency: "usd",
    method: amountCents === null ? null : "cash",
  });
}

const payment = () => getBookingPayment(ctx.db, ctx.shop.id, seat);
const balance = () => depositBalanceOf(ctx.db, ctx.shop.id, seat);
const deskOwed = async () =>
  (await getOrderBookingContext(ctx.db, ctx.shop.id, seat))?.balanceOwedCents ?? null;
const online = async () => liveSeat(await getReadyPageData(ctx.db, seat)).payableBalanceCents;

async function payRestOnline() {
  const started = await startBalanceCheckout(
    ctx.db,
    {
      shopId: ctx.shop.id,
      bookingId: seat,
      customerEmail: "pat@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: () => "Rest",
    },
    recordingCheckout({
      createCheckoutSession: async (request) => ({
        status: "created",
        stripeSessionId: `cs_rest_${++invoices}`,
        stripeStatus: "open",
        paymentStatus: "unpaid",
        checkoutUrl: "https://checkout.stripe.com/c/pay/rest",
        amountTotalCents: request.lineItems[0]?.unitAmountCents ?? 0,
        taxAmountCents: null,
        stripeCustomerId: null,
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      }),
    }).provider,
  );
  if (!started.ok) throw new Error(started.reason);
  advanceClock();
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: started.checkout.stripeSessionId,
    settledTotalCents: started.checkout.totalCents,
  });
}

describe("an invoice paid on a seat that owes the rest of its fare", () => {
  it("still offers the tuition once the e-learning invoice is paid, then settles the seat", async () => {
    await payDeposit();
    await payOnline(await invoice({ e_learning_fee: E_LEARNING }));

    expect(await payment()).toMatchObject({
      status: "deposit_paid",
      amountCents: DEPOSIT + E_LEARNING,
    });
    expect(await online()).toBe(COURSE - DEPOSIT - E_LEARNING);
    expect(await deskOwed()).toBe(COURSE - DEPOSIT - E_LEARNING);

    await payRestOnline();
    expect(await payment()).toMatchObject({ status: "paid", amountCents: COURSE });
  });

  it("reads paid once the invoice covers the whole balance", async () => {
    await payDeposit();
    await payOnline(await invoice({ course_fee: COURSE - DEPOSIT }));
    expect(await payment()).toMatchObject({ status: "paid", amountCents: COURSE });
    expect(await balance()).toBeNull();
  });

  it("stays part paid one cent short of the fare", async () => {
    await payDeposit();
    await payOnline(await invoice({ course_fee: COURSE - DEPOSIT - 1 }));
    expect(await balance()).toMatchObject({ balanceCents: 1 });
  });

  it("does not count a rental toward the fare, however large", async () => {
    await payDeposit();
    await payOnline(await invoice({ rental: COURSE }));
    expect(await payment()).toMatchObject({ status: "deposit_paid" });
    expect(await online()).toBe(COURSE - DEPOSIT);
    expect(await deskOwed()).toBe(COURSE - DEPOSIT);
  });

  it("counts only the fare lines of an invoice that mixes them with extras", async () => {
    await payDeposit();
    await payOnline(await invoice({ course_fee: 20_000, nitrox: 2_000, merchandise: 3_000 }));
    expect(await balance()).toMatchObject({ balanceCents: COURSE - DEPOSIT - 20_000 });
  });

  it("adds two part invoices up to the fare", async () => {
    await payDeposit();
    await payOnline(await invoice({ e_learning_fee: E_LEARNING }));
    await payOnline(await invoice({ course_fee: TUITION - DEPOSIT }));
    expect(await payment()).toMatchObject({ status: "paid", amountCents: COURSE });
  });

  it("changes nothing when Stripe delivers the same invoice twice", async () => {
    await payDeposit();
    const extra = await invoice({ rental: 4_000 });
    await payOnline(extra);
    const before = await payment();
    await payOnline(extra);
    expect((await payment())?.id).toBe(before?.id);
  });

  it("never takes a seat that is already paid back to part paid", async () => {
    await payDeposit();
    await payOnline(await invoice({ course_fee: COURSE - DEPOSIT }));
    await payOnline(await invoice({ rental: 4_000 }));
    expect(await payment()).toMatchObject({ status: "paid", amountCents: COURSE + 4_000 });
  });

  it("clears the boarding payment gate exactly as the deposit did", async () => {
    await ctx.db
      .insert(tripRequirements)
      .values({ shopId: ctx.shop.id, tripId: ctx.reef.id, requiresPayment: true })
      .onConflictDoUpdate({ target: tripRequirements.tripId, set: { requiresPayment: true } });
    const gate = async () =>
      (await getBookingReadinessDetail(ctx.db, seat))?.readiness.blockers.filter((blocker) =>
        blocker.code.startsWith("payment"),
      );
    expect(await gate()).toHaveLength(1);
    await payDeposit();
    expect(await gate()).toEqual([]);
    await payOnline(await invoice({ rental: 4_000 }));
    expect(await gate()).toEqual([]);
  });
});

describe("invoices beside other kinds of money", () => {
  it("counts a deposit invoiced on an unpaid seat", async () => {
    await payOnline(await invoice({ deposit: DEPOSIT }));
    expect(await payment()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT });
    expect(await online()).toBe(COURSE - DEPOSIT);
  });

  it("completes the seat when the deposit checkout lands after the invoice for the rest", async () => {
    const session = await openDeposit();
    await payOnline(await invoice({ course_fee: COURSE - DEPOSIT }));
    expect(await payment()).toMatchObject({ status: "deposit_paid" });
    await settleDeposit(session);
    expect(await payment()).toMatchObject({ status: "paid", amountCents: COURSE });
  });

  it("leaves the rest to the desk when the invoice was paid in cash there", async () => {
    await payDeposit();
    await payAtCounter(await invoice({ e_learning_fee: E_LEARNING }));
    const owed = COURSE - DEPOSIT - E_LEARNING;
    expect(await payment()).toMatchObject({
      status: "deposit_paid",
      provider: "cash",
      amountCents: DEPOSIT + E_LEARNING,
    });
    expect(await balance()).toMatchObject({ balanceCents: owed, deskCollects: true });
    expect(await online()).toBeNull();
    expect(await deskOwed()).toBe(owed);

    await payAtCounter(await invoice({ course_fee: owed }));
    expect(await payment()).toMatchObject({ status: "paid" });
  });

  it.each([
    ["online", payOnline],
    ["at the counter", payAtCounter],
  ])("keeps a cash deposit when an extra is paid %s", async (_where, pay) => {
    await handDeposit(DEPOSIT);
    await pay(await invoice({ rental: 4_000 }));
    expect(await payment()).toMatchObject({
      status: "deposit_paid",
      provider: "mixed",
      amountCents: DEPOSIT + 4_000,
      manualHeldCents: DEPOSIT,
    });
    expect(await deskOwed()).toBe(COURSE - DEPOSIT);
  });

  it("adds an extra paid online to a seat the desk marked paid below its price", async () => {
    advanceClock();
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "paid",
      amountCents: 20_000,
      currency: "usd",
      method: "cash",
    });
    await payOnline(await invoice({ rental: 4_000 }));
    expect(await payment()).toMatchObject({
      status: "paid",
      provider: "mixed",
      amountCents: 24_000,
      manualHeldCents: 20_000,
    });
  });

  it("adds an extra to a seat paid by card before its price went up", async () => {
    await payDeposit();
    await payRestOnline();
    await ctx.db.update(courses).set({ priceCents: TUITION + 5_000 });
    await payOnline(await invoice({ rental: 4_000 }));
    expect(await payment()).toMatchObject({ status: "paid", amountCents: COURSE + 4_000 });
  });

  it("keeps cash taken while the deposit page was open", async () => {
    const session = await openDeposit();
    await handDeposit(5_000);
    await settleDeposit(session);
    expect(await payment()).toMatchObject({
      status: "deposit_paid",
      provider: "mixed",
      amountCents: DEPOSIT + 5_000,
      manualHeldCents: 5_000,
    });
  });

  it("keeps a cash deposit when the counter takes the rest by invoice", async () => {
    await handDeposit(DEPOSIT);
    await payAtCounter(await invoice({ course_fee: COURSE - DEPOSIT }));
    expect(await payment()).toMatchObject({ status: "paid", amountCents: COURSE });
  });

  it("asks nothing more after a hand-marked deposit of no recorded amount", async () => {
    await handDeposit(null);
    await payOnline(await invoice({ course_fee: 20_000 }));
    expect(await payment()).toMatchObject({ status: "paid" });
  });

  it("reads paid once a trip fee is paid on a departure with no price", async () => {
    await ctx.db
      .update(tripsWithDeleted)
      .set({ courseId: null, priceCents: null })
      .where(eq(tripsWithDeleted.id, ctx.reef.id));
    await payOnline(await invoice({ trip_fee: 4_000 }));
    expect(await payment()).toMatchObject({ status: "paid" });
  });

  it("does not read paid when an extra's refund fails and its money comes back", async () => {
    await payDeposit();
    const extra = await invoice({ rental: 4_000 });
    await payOnline(extra);
    await ctx.db
      .update(orders)
      .set({ stripePaymentIntentId: "pi_extra" })
      .where(eq(orders.id, extra.id));
    const source = { stripeAccountId: "acct_test", paymentIntentId: "pi_extra" };
    advanceClock();
    await recordStripeChargeRefund(ctx.db, {
      ...source,
      chargeId: "ch_extra",
      amountRefundedCents: 4_000,
      occurredAt: nowDate(),
    });
    expect(await payment()).toMatchObject({ status: "partly_refunded", amountCents: DEPOSIT });
    advanceClock();
    await recordStripeRefundFailure(ctx.db, {
      ...source,
      refund: {
        id: "re_extra",
        amountCents: 4_000,
        currency: "usd",
        status: "failed",
        failureReason: null,
      },
      occurredAt: nowDate(),
    });
    expect(await payment()).toMatchObject({
      status: "deposit_paid",
      amountCents: DEPOSIT + 4_000,
    });
    expect(await online()).toBe(COURSE - DEPOSIT);
  });
});
