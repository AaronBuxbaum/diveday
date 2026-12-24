import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { applyInvoicePaid, createOrder, recordOrderPaymentIntent } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { bookings, checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const PRICE = 18_000;
const DEPOSIT = 5_000;

it("holds nothing on a seat whose half of the party deposit and whose invoice both went back", async () => {
  const ctx = await checkoutContext();
  const sam = ctx.bookingIds[1];
  const { db, shop } = ctx;
  await db
    .update(tripsWithDeleted)
    .set({ depositCents: DEPOSIT })
    .where(eq(tripsWithDeleted.id, ctx.reef.id));
  const deposit = await startBookingCheckout(
    db,
    startInput(shop.id, ctx.reef.id, ctx.bookingIds),
    fakeCheckout(),
  );
  if (!deposit.ok) throw new Error(deposit.reason);
  await markCheckoutPaidBySessionId(db, {
    stripeSessionId: deposit.checkout.stripeSessionId,
    settledTotalCents: 2 * DEPOSIT,
  });
  await db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: "pi_party_deposit" })
    .where(eq(checkoutsOfEitherPurpose.id, deposit.checkout.id));
  advanceClock();

  const refund = (paymentIntentId: string, amountRefundedCents: number) =>
    recordStripeChargeRefund(db, {
      stripeAccountId: "acct_test",
      paymentIntentId,
      chargeId: `ch_${paymentIntentId}`,
      amountRefundedCents,
      occurredAt: nowDate(),
    });
  await refund("pi_party_deposit", DEPOSIT);
  const actor = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const [held] = await listUnattributedRefunds(db, shop.id);
  if (!held) throw new Error("not parked");
  const matched = await attributeUnattributedRefund(db, {
    shopId: shop.id,
    intentId: held.intentId,
    actorPersonId: actor,
    target: { bookingId: sam },
  });
  expect(matched).toEqual({ status: "attributed", remainingCents: 0 });
  advanceClock();

  const [booking] = await db.select().from(bookings).where(eq(bookings.id, sam));
  if (!booking) throw new Error("seat missing");
  const invoiced = await createOrder(
    db,
    {
      shopId: shop.id,
      personId: booking.personId,
      bookingId: sam,
      createdByPersonId: actor,
      lineItems: [{ kind: "trip_fee", description: "Fare", quantity: 1, unitAmountCents: PRICE }],
    },
    fakeInvoicing(),
  );
  if (!invoiced.ok) throw new Error(invoiced.reason);
  const stripeInvoiceId = mustExist(invoiced.order.stripeInvoiceId, "a Stripe invoice id");
  await applyInvoicePaid(db, { stripeInvoiceId, amountPaidCents: PRICE });
  await recordOrderPaymentIntent(db, { stripeInvoiceId, paymentIntentId: "pi_sam_invoice" });
  advanceClock();
  expect((await refund("pi_sam_invoice", PRICE)).status).toBe("order_refunded");

  expect(await getBookingPayment(db, shop.id, sam)).toMatchObject({
    status: "refunded",
    amountCents: 0,
  });
});
