import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { bookings, courses, tripsWithDeleted } from "@/db/schema/index";
import { getReadyPageData } from "@/features/boarding/ready";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const TUITION = 45_000;
const E_LEARNING = 15_000;
const DEPOSIT = 10_000;

it("does not ask a student online for the e-learning the desk has already invoiced", async () => {
  const ctx = await checkoutContext();
  const seat = ctx.bookingIds[0] as string;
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
  const stripe = recordingCheckout();
  const deposit = await startBookingCheckout(
    ctx.db,
    { ...startInput(ctx.shop.id, ctx.reef.id, [seat]) },
    stripe.provider,
  );
  if (!deposit.ok) throw new Error(deposit.reason);
  await markCheckoutPaidBySessionId(ctx.db, deposit.checkout.stripeSessionId, undefined, DEPOSIT);
  advanceClock();
  // Control: with nothing invoiced, the balance is tuition plus e-learning, less the deposit.
  expect((await getReadyPageData(ctx.db, seat))?.payableBalanceCents).toBe(
    TUITION + E_LEARNING - DEPOSIT,
  );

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
        {
          kind: "e_learning_fee",
          description: "Open Water e-learning",
          quantity: 1,
          unitAmountCents: E_LEARNING,
        },
      ],
    },
    fakeInvoicing(),
  );
  expect(invoiced).toMatchObject({ ok: true });

  const online = (await getReadyPageData(ctx.db, seat))?.payableBalanceCents ?? 0;
  // Deposit + the open invoice + what the page asks for must never pass the course's price.
  expect(DEPOSIT + E_LEARNING + online).toBeLessThanOrEqual(TUITION + E_LEARNING);
});
