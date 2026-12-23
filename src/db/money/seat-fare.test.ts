import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getBookingReadinessDetail } from "@/db/boarding/readiness";
import { checkoutContextFor } from "@/db/money/checkouts.test-support";
import { applyInvoicePaid, createOrder } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import {
  bookings,
  courses,
  type OrderLineItemKind,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const context = checkoutContextFor(fileScopedShopContext());
let ctx: Awaited<ReturnType<typeof context>>;
let seat: string;
let staff: string;
let invoices = 0;

async function setCourse(priceCents: number | null, eLearningPriceCents: number | null) {
  const [course] = await ctx.db.select().from(courses).where(eq(courses.shopId, ctx.shop.id));
  if (!course) throw new Error("no course");
  await ctx.db
    .update(courses)
    .set({ priceCents, eLearningPriceCents })
    .where(eq(courses.id, course.id));
  await ctx.db
    .update(tripsWithDeleted)
    .set({ courseId: course.id, priceCents: null })
    .where(eq(tripsWithDeleted.id, ctx.reef.id));
}

beforeEach(async () => {
  ctx = await context();
  seat = firstRow(ctx.bookingIds, "seat");
  staff = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  await ctx.db
    .insert(tripRequirements)
    .values({ shopId: ctx.shop.id, tripId: ctx.reef.id, requiresPayment: true })
    .onConflictDoUpdate({ target: tripRequirements.tripId, set: { requiresPayment: true } });
});

async function payInvoice(kind: OrderLineItemKind, unitAmountCents: number) {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
  if (!booking) throw new Error("no seat");
  const base = fakeInvoicing();
  const stripeInvoiceId = `in_seat_fare_${++invoices}`;
  const created = await createOrder(
    ctx.db,
    {
      shopId: ctx.shop.id,
      personId: booking.personId,
      bookingId: seat,
      createdByPersonId: staff,
      lineItems: [{ kind, description: kind, quantity: 1, unitAmountCents }],
    },
    fakeInvoicing({
      createInvoice: async (request) => {
        const result = await base.createInvoice(request);
        return result.status === "created" ? { ...result, stripeInvoiceId } : result;
      },
    }),
  );
  if (!created.ok) throw new Error(created.reason);
  advanceClock();
  await applyInvoicePaid(ctx.db, {
    stripeInvoiceId: invoiceIdOf(created.order),
    amountPaidCents: created.order.totalCents,
  });
}

const blockers = async () =>
  (await getBookingReadinessDetail(ctx.db, seat))?.readiness.blockers
    .map((blocker) => blocker.code)
    .filter((code) => code.startsWith("payment"));

describe("e-learning alone on a course with no tuition price", () => {
  it.each([
    ["the e-learning is priced", 15_000],
    ["neither part is priced", null],
  ])(
    "still owes the payment to board until the tuition is paid, where %s",
    async (_priced, eLearning) => {
      await setCourse(null, eLearning);
      await payInvoice("e_learning_fee", 15_000);
      expect(await blockers()).toEqual(["payment_due"]);
      await payInvoice("course_fee", 45_000);
      expect(await blockers()).toEqual([]);
    },
  );
});
