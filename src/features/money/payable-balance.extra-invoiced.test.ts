import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { bookings, tripsWithDeleted } from "@/db/schema/index";
import { getReadyPageData } from "@/features/boarding/ready";
import { sendDueReminders } from "@/features/messages/reminders";
import { emailsFor } from "@/features/messages/reminders.test-support";
import { HOUR_MS } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms, recordingCheckout } from "@/test/fakes";
import { text } from "@/test/narrow";
import { liveSeat } from "@/test/ready-page";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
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

describe("a small extra invoiced on a seat that owes its fare", () => {
  it("leaves the fare's balance payable online", async () => {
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
          { kind: "nitrox", description: "Nitrox, two tanks", quantity: 2, unitAmountCents: 1_000 },
        ],
      },
      fakeInvoicing(),
    );
    expect(invoiced).toMatchObject({ ok: true });
    expect(await readyBalance()).toBe(BALANCE);
    expect(await weekOutReminder()).toHaveProperty("balance");
  });
});
