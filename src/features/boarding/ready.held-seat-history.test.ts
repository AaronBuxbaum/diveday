import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { readReadyThread } from "@/app/(token)/ready/[token]/_components/thread-reads";
import { createBooking } from "@/db/bookings/bookings";
import { createDivePackage, grantPackageEntitlements } from "@/db/money/dive-packages";
import { upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { bookings, courses, orders, tripsWithDeleted } from "@/db/schema/index";
import { createTrip, listStaff } from "@/db/trips/trips";
import { recordCourseMaterialsDone } from "@/features/training/course-materials";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { getReadyPageData } from "./ready";

const ctx = fileScopedShopContext();
const base = new Date(Math.ceil(nowDate().getTime() / HOUR_MS) * HOUR_MS + 20 * 24 * HOUR_MS);

async function departure(title: string, offsetHours: number, plannedDives = 1) {
  const startsAt = new Date(base.getTime() + offsetHours * HOUR_MS);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 6,
    plannedDives,
  });
  if (!trip) throw new Error(`createTrip refused ${title}`);
  return trip;
}

async function book(tripId: string) {
  const booked = await createBooking(ctx.db, {
    actor: "staff",
    shopId: ctx.shop.id,
    tripId,
    fullName: "Ines Flyhome",
    email: "ines-held@example.com",
  });
  if (!booked.ok) throw new Error(`booking failed: ${booked.reason}`);
  return booked.bookingId;
}

async function bookHeld(tripId: string) {
  const bookingId = await book(tripId);
  await ctx.db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Tom Marsh" })
    .where(eq(bookings.id, bookingId));
  return bookingId;
}

async function seatOn(tripId: string) {
  const [row] = await ctx.db
    .select({ id: bookings.id })
    .from(bookings)
    .where(eq(bookings.tripId, tripId));
  if (!row) throw new Error("no seat on that departure");
  return row.id;
}

async function personOf(bookingId: string) {
  const [row] = await ctx.db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  if (!row) throw new Error("no such booking");
  return row.personId;
}

async function heldPage(bookingId: string) {
  const data = await getReadyPageData(ctx.db, bookingId);
  if (data?.kind !== "held") throw new Error(`read ${data?.kind ?? "none"}`);
  return data;
}

async function threadOf(bookingId: string) {
  const data = await getReadyPageData(ctx.db, bookingId);
  if (data?.kind !== "held" && data?.kind !== "live") {
    throw new Error(`read ${data?.kind ?? "none"}`);
  }
  return readReadyThread(ctx.db, {
    data,
    bookingId,
    partyClaimsPromise: Promise.resolve([]),
    paymentMayBeInFlight: false,
    delivered: true,
  });
}

describe("a held seat's link says nothing about the matched person's history", () => {
  it("never carries whose record the seat was matched to", async () => {
    const seat = await bookHeld((await departure("Today", 0)).id);
    expect(JSON.stringify(await heldPage(seat))).not.toContain(await personOf(seat));
  });

  it.each([
    ["two days before", -48],
    ["the day before", -24],
    ["the morning after", 20],
  ])(
    "says the same wait, and no clock time, whether or not they dive %s",
    async (_when, offsetHours) => {
      const one = await bookHeld((await departure("One tank", 0)).id);
      const two = await bookHeld((await departure("Two tank", 0, 2)).id);
      const other = await departure("Other", offsetHours);
      expect((await threadOf(one)).flySafePlan).toEqual({ hours: 24 });
      expect((await threadOf(two)).flySafePlan).toEqual({ hours: 24 });
      await bookHeld(other.id);
      await ctx.db
        .update(tripsWithDeleted)
        .set({ exceedsNoDecoLimits: true })
        .where(eq(tripsWithDeleted.id, other.id));
      expect((await threadOf(one)).flySafePlan).toEqual({ hours: 24 });
      expect((await threadOf(two)).flySafePlan).toEqual({ hours: 24 });
      expect((await threadOf(await seatOn(other.id))).flySafePlan).toBeNull();
    },
  );

  it("says no wait to a held snorkeler", async () => {
    const seat = await bookHeld((await departure("Reef", 0)).id);
    await ctx.db
      .update(bookings)
      .set({ participantType: "snorkeler" })
      .where(eq(bookings.id, seat));
    expect((await threadOf(seat)).flySafePlan).toBeNull();
  });

  it("does not show their finished course materials from another session", async () => {
    const { db, shop } = ctx;
    const [course] = await db
      .select({ id: courses.id })
      .from(courses)
      .where(eq(courses.shopId, shop.id))
      .limit(1);
    const [staff] = await listStaff(db, shop.id);
    if (!course || !staff) throw new Error("seed is missing a course or staff");
    const pool = await departure("Pool", 0);
    const sea = await departure("Sea", 72);
    const own = await book(pool.id);
    const seat = await bookHeld(sea.id);
    await db
      .update(tripsWithDeleted)
      .set({ courseId: course.id })
      .where(inArray(tripsWithDeleted.id, [pool.id, sea.id]));
    const tick = (bookingId: string) =>
      recordCourseMaterialsDone(db, {
        shopId: shop.id,
        bookingId,
        staffPersonId: staff.person.id,
        done: true,
      });
    expect(await tick(own)).toEqual({ ok: true });
    expect((await heldPage(seat)).courseMaterialsDone).toBe(false);
  });

  it("does not count their prepaid dives", async () => {
    const { db, shop } = ctx;
    const seat = await bookHeld((await departure("Today", 0)).id);
    const personId = await personOf(seat);
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const fiveDives = await createDivePackage(db, {
      shopId: shop.id,
      name: "Five fun dives",
      diveCount: 5,
      priceCents: 20_000,
      scope: "fun_dives",
      validUntil: null,
    });
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId,
        createdByPersonId: personId,
        description: "Five fun dives",
        status: "paid",
        paidAt: nowDate(),
        totalCents: 20_000,
        amountPaidCents: 20_000,
        currency: "usd",
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_test",
        stripeInvoiceId: "in_held_seat",
      })
      .returning();
    if (!fiveDives || !order) throw new Error("package or order insert returned no row");
    await grantPackageEntitlements(db, {
      shopId: shop.id,
      packageId: fiveDives.id,
      personId,
      orderId: order.id,
      diveCount: 5,
      validUntil: null,
    });
    expect((await threadOf(seat)).packageDives).toEqual({ left: 0, usedHere: 0, groups: [] });
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null, identityBookedAs: null })
      .where(eq(bookings.id, seat));
    expect((await threadOf(seat)).packageDives.left).toBe(5);
  });
});
