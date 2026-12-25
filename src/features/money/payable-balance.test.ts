import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  markCheckoutPaidBySessionId,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { setShopStripeAccountStatus } from "@/db/money/stripe-accounts";
import {
  bookingPaymentEvents,
  bookings,
  notificationDeliveries,
  tripsWithDeleted,
} from "@/db/schema/index";
import { getReadyPageData } from "@/features/boarding/ready";
import { sendDueReminders } from "@/features/messages/reminders";
import { emailsFor } from "@/features/messages/reminders.test-support";
import { getOrderBookingContext } from "@/features/money/order-booking";
import { paymentMarkFactsForTrip } from "@/features/money/payment-marks";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { fakeEmail, fakeSms, recordingCheckout } from "@/test/fakes";
import { text } from "@/test/narrow";
import { otherShop } from "@/test/other-shop";
import { countQueries } from "@/test/query-count";
import { liveSeat } from "@/test/ready-page";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { payableBalancesFor } from "./payable-balance";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const NOBODY = "00000000-0000-4000-8000-000000000000";
const PRICE = 18_000;
const DEPOSIT = 5_000;
const BALANCE = PRICE - DEPOSIT;

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let seat: string;
const stripe = recordingCheckout();

beforeEach(async () => {
  ctx = await checkoutContext();
  seat = text(ctx.bookingIds[0]);
  await ctx.db
    .update(tripsWithDeleted)
    .set({ depositCents: DEPOSIT })
    .where(eq(tripsWithDeleted.id, ctx.reef.id));
  const deposit = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, ctx.bookingIds),
    stripe.provider,
  );
  if (!deposit.ok) throw new Error(deposit.reason);
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: deposit.checkout.stripeSessionId,
    settledTotalCents: DEPOSIT * ctx.bookingIds.length,
  });
  advanceClock();
});

async function payTheRest() {
  const rest = await startBalanceCheckout(
    ctx.db,
    {
      shopId: ctx.shop.id,
      bookingId: seat,
      customerEmail: "pat@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    stripe.provider,
  );
  if (!rest.ok) throw new Error(rest.reason);
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: rest.checkout.stripeSessionId,
    settledTotalCents: BALANCE,
  });
}

const readyBalance = async () => liveSeat(await getReadyPageData(ctx.db, seat)).payableBalanceCents;

async function weekOutReminder() {
  const email = fakeEmail();
  await sendDueReminders(ctx.db, {
    now: new Date(ctx.reef.startsAt.getTime() - 100 * HOUR_MS),
    emailProvider: email.provider,
    smsProvider: fakeSms().provider,
    appOrigin: "https://diveday.example",
  });
  return emailsFor(email, seat)[0];
}

describe("paying the rest of the fare before the trip", () => {
  it("is offered on the diver's page until it is paid", async () => {
    expect(await readyBalance()).toBe(BALANCE);
    await payTheRest();
    expect(await readyBalance()).toBeNull();
  });

  it("is not offered on a seat whose diver staff have not confirmed", async () => {
    await ctx.db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, seat));
    const held = await getReadyPageData(ctx.db, seat);
    expect(held?.kind).toBe("held");
    expect(held).not.toHaveProperty("payableBalanceCents");
  });

  it("is not offered once the shop cannot take cards", async () => {
    await setShopStripeAccountStatus(ctx.db, "acct_test", {
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: true,
    });
    expect(await readyBalance()).toBeNull();
    expect(await weekOutReminder()).not.toHaveProperty("balance");
  });

  it("is not offered while the desk's invoice for the seat is open", async () => {
    const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
    if (!booking) throw new Error("seat missing");
    const invoiced = await createOrder(
      ctx.db,
      {
        shopId: ctx.shop.id,
        personId: booking.personId,
        bookingId: seat,
        createdByPersonId: await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL),
        lineItems: [
          { kind: "trip_fee", description: "Balance", quantity: 1, unitAmountCents: BALANCE },
        ],
      },
      fakeInvoicing(),
    );
    expect(invoiced).toMatchObject({ ok: true });
    expect(await readyBalance()).toBeNull();
    expect(liveSeat(await getReadyPageData(ctx.db, seat)).depositBalanceCents).toBe(BALANCE);
    expect(await weekOutReminder()).not.toHaveProperty("balance");
  });

  it("is left out of the reminder once the shop cannot take cards", async () => {
    await setShopStripeAccountStatus(ctx.db, "acct_test", {
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: true,
    });
    const reminder = await weekOutReminder();
    expect(reminder).toMatchObject({ kind: "trip_reminder_7d" });
    expect(reminder).not.toHaveProperty("balance");
  });

  it("is in the week-out reminder, and gone from it once paid", async () => {
    expect(await weekOutReminder()).toMatchObject({
      kind: "trip_reminder_7d",
      balance: { cents: BALANCE, currency: "usd" },
    });
    await ctx.db.delete(notificationDeliveries).where(eq(notificationDeliveries.bookingId, seat));
    await payTheRest();
    expect(await weekOutReminder()).not.toHaveProperty("balance");
  });

  it("is the figure the desk sees too, whatever gear was paid beside the deposit", async () => {
    await ctx.db
      .update(bookingPaymentEvents)
      .set({ amountCents: DEPOSIT + 4_000, sourceHeldCents: DEPOSIT + 4_000 })
      .where(eq(bookingPaymentEvents.bookingId, seat));
    const facts = (await paymentMarkFactsForTrip(ctx.db, ctx.shop.id, ctx.reef.id)).get(seat);
    expect(facts?.balanceOwedCents).toBe(BALANCE);
    expect(await getOrderBookingContext(ctx.db, ctx.shop.id, seat)).toMatchObject({
      balanceOwedCents: BALANCE,
    });
  });

  it("reads as a paid balance on the guest list only after it is paid", async () => {
    const facts = async () =>
      (await paymentMarkFactsForTrip(ctx.db, ctx.shop.id, ctx.reef.id)).get(seat)?.balancePaid;
    expect(await facts()).toBe(false);
    await payTheRest();
    expect(await facts()).toBe(true);
  });

  it("answers every seat asked about, and only this shop's", async () => {
    const [mine = "", other = ""] = ctx.bookingIds;
    const seatOf = (id: string, email: string | null = "pat@example.com") => ({
      id,
      email,
      identityUnconfirmedAt: null,
    });
    const asked = [seatOf(mine), seatOf(other)];
    const answer = (seats: typeof asked, shopId = ctx.shop.id) =>
      payableBalancesFor(ctx.db, shopId, seats).then((balances) => [...balances]);
    expect(await answer(asked)).toEqual([
      [mine, BALANCE],
      [other, BALANCE],
    ]);
    expect(await answer([seatOf(mine, null), seatOf(other)])).toEqual([[other, BALANCE]]);
    await payTheRest();
    expect(await answer(asked)).toEqual([[other, BALANCE]]);
    expect(await answer([])).toEqual([]);
    expect(await answer(asked, (await otherShop(ctx.db)).shop.id)).toEqual([]);
  });

  it("asks nothing for no seats, and never reads the card account when nobody owes", async () => {
    const log = countQueries(await unseededTestDb());
    expect((await payableBalancesFor(log.db, NOBODY, [])).size).toBe(0);
    expect(log.count()).toBe(0);
    const unknown = { id: NOBODY, email: "pat@example.com", identityUnconfirmedAt: null };
    expect((await payableBalancesFor(log.db, NOBODY, [unknown])).size).toBe(0);
    expect(log.statements).toEqual([expect.stringContaining('from "bookings"')]);
  });
});
