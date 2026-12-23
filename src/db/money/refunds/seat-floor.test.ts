import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { applyInvoicePaid, createOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { markReconciliationHoldHandled } from "@/db/money/payment-operations";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund, refundBookingOnShopCancellation } from "@/db/money/refunds";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookings, checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, recordingCheckout } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const PRICE = 18_000;
const DEPOSIT = 5_000;
const BALANCE = PRICE - DEPOSIT;

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let pat: string;
let sam: string;

function stripe(stripeSessionId: string) {
  return recordingCheckout({
    createCheckoutSession: async (request) => ({
      status: "created",
      stripeSessionId,
      stripeStatus: "open",
      paymentStatus: "unpaid",
      checkoutUrl: `https://checkout.stripe.com/c/pay/${stripeSessionId}`,
      amountTotalCents: request.lineItems.reduce(
        (sum, line) => sum + line.unitAmountCents * line.quantity,
        0,
      ),
      taxAmountCents: null,
      stripeCustomerId: null,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    }),
  }).provider;
}

beforeEach(async () => {
  ctx = await checkoutContext();
  [pat, sam] = ctx.bookingIds as [string, string];
  await ctx.db
    .update(tripsWithDeleted)
    .set({ depositCents: DEPOSIT })
    .where(eq(tripsWithDeleted.id, ctx.reef.id));
  const deposit = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, ctx.bookingIds),
    stripe("cs_party_deposit"),
  );
  if (!deposit.ok) throw new Error(deposit.reason);
  await ctx.db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: "pi_party_deposit" })
    .where(eq(checkoutsOfEitherPurpose.id, deposit.checkout.id));
});

async function depositSettles() {
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: "cs_party_deposit",
    settledTotalCents: 2 * DEPOSIT,
  });
  advanceClock();
}

async function dashboardRefund(amountRefundedCents: number) {
  const outcome = await recordStripeChargeRefund(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: "pi_party_deposit",
    chargeId: "ch_party_deposit",
    amountRefundedCents,
    occurredAt: nowDate(),
  });
  advanceClock();
  return outcome.status;
}

async function matchParkedTo(bookingId: string) {
  const [held] = await listUnattributedRefunds(ctx.db, ctx.shop.id);
  if (!held) throw new Error("not parked");
  const outcome = await attributeUnattributedRefund(ctx.db, {
    shopId: ctx.shop.id,
    intentId: held.intentId,
    actorPersonId: await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL),
    target: { bookingId },
  });
  advanceClock();
  return outcome.status;
}

const heldBySam = async () => (await getBookingPayment(ctx.db, ctx.shop.id, sam))?.amountCents;

const heldByPat = async () => (await getBookingPayment(ctx.db, ctx.shop.id, pat))?.amountCents;

async function samPaysAnInvoice(kind: "trip_fee" | "rental", unitAmountCents: number) {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, sam));
  if (!booking) throw new Error("no seat");
  const created = await createOrder(
    ctx.db,
    {
      shopId: ctx.shop.id,
      personId: booking.personId,
      bookingId: sam,
      createdByPersonId: await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL),
      lineItems: [{ kind, description: "Invoice", quantity: 1, unitAmountCents }],
    },
    fakeInvoicing(),
  );
  if (!created.ok) throw new Error(created.reason);
  advanceClock();
  const paid = await applyInvoicePaid(ctx.db, {
    stripeInvoiceId: created.order.stripeInvoiceId ?? "",
    amountPaidCents: unitAmountCents,
  });
  expect(paid.status).toBe("settled");
  advanceClock();
}

async function staffHandleTheHeldInvoice() {
  const actorPersonId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  let handled = 0;
  for (const row of await listUnfinished(ctx.db, ctx.shop.id, "payment_operation"))
    if (
      (await markReconciliationHoldHandled(ctx.db, {
        shopId: ctx.shop.id,
        holdId: row.intent.id,
        actorPersonId,
      })) === "handled"
    )
      handled += 1;
  expect(handled).toBe(1);
}

it("leaves the other seat's half to match when the invoice was paid before the deposit", async () => {
  await samPaysAnInvoice("trip_fee", BALANCE);
  await depositSettles();
  expect(await heldBySam()).toBe(PRICE);
  expect(await dashboardRefund(2 * DEPOSIT)).toBe("checkout_unattributed");

  await matchParkedTo(sam);

  expect(await heldBySam()).toBe(BALANCE);
  const stillToMatch = (await listUnattributedRefunds(ctx.db, ctx.shop.id))[0]?.amountCents ?? 0;
  expect((await heldByPat()) ?? 0).toBe(stillToMatch);
});

it("takes the rest of a deposit off a seat whose paid invoice waits apart from it", async () => {
  await depositSettles();
  await dashboardRefund(2_000);
  await matchParkedTo(sam);
  expect(await heldBySam()).toBe(3_000);
  await samPaysAnInvoice("trip_fee", 15_000);
  expect(await heldBySam()).toBe(3_000);
  await staffHandleTheHeldInvoice();

  await dashboardRefund(5_000);
  await matchParkedTo(sam);

  await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, sam));
  const sent: unknown[] = [];
  await refundBookingOnShopCancellation(
    ctx.db,
    { shopId: ctx.shop.id, bookingId: sam },
    fakeCheckout({
      refundCheckoutSession: async (_account, session, key, cents) => {
        sent.push([session, cents]);
        return { status: "refunded", refundId: `re_${key}` };
      },
    }),
  );
  expect(sent).toEqual([]);
});

it("takes the deposit off a part-cash seat whose rental invoice waits apart from it", async () => {
  await depositSettles();
  await setBookingPayment(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: sam,
    status: "paid",
    amountCents: PRICE,
    manualHeldCents: BALANCE,
    method: "cash",
    currency: "usd",
    provider: "mixed",
    providerRef: "cs_party_deposit",
  });
  advanceClock();
  await samPaysAnInvoice("rental", 4_000);
  expect(await heldBySam()).toBe(PRICE);

  await dashboardRefund(DEPOSIT);
  await matchParkedTo(sam);

  expect(await heldBySam()).toBe(BALANCE);
});
