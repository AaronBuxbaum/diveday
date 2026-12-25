import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { upsertTripRequirements } from "@/db/boarding/readiness";
import { createBooking, createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  markCheckoutPaidBySessionId,
  recordCheckoutPaymentIntent,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { createPerson } from "@/db/people/people";
import { courses, peopleWithRemoved, personRoles, tripsWithDeleted } from "@/db/schema/index";
import { convertImportedSiteProseToUnit } from "@/db/sites/dive-site-template-updates";
import { listNonBoatOfferOptions } from "@/db/trips/blowout-alternatives";
import { readRecoveryActivities } from "@/db/trips/recovery-activities";
import { createTrip, setTripStatus } from "@/db/trips/trips";
import { strandedMoveOffer } from "@/features/bookings/move-offer";
import { issuePartySeatClaims } from "@/features/bookings/seat-claims";
import { issuedCardsForTrip } from "@/features/certifications/agency-processing";
import { previewPartyPayment } from "@/features/money/payment-marks";
import { listUnattributedRefunds } from "@/features/money/unattributed-refunds";
import { getSafetyMonth, getSafetyYear } from "@/features/safety/safety-report/store";
import { chartersRelyingOnCourseSeats } from "@/features/training/course-dependent-seats";
import { toEmail } from "@/lib/people/email";
import { DAY_MS, HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fakeCheckout } from "@/test/fakes";
import { countingShopContext, expectQueryCountInvariant } from "@/test/query-count";
import { insertCard, insertTripAssignment } from "@/test/rows";
import { setBookingPayment } from "@/test/seat-payment";
import { createRecoveryActivity } from "./recovery-activities";
import { classroomFixture } from "./recovery-activities/fixture.test-support";

type Shop = Awaited<ReturnType<typeof countingShopContext>>["shop"];

async function departure(
  db: AppDb,
  shop: Shop,
  title: string,
  inDays: number,
  extra: Partial<Parameters<typeof createTrip>[1]> = {},
) {
  const startsAt = new Date(nowMs() + inDays * DAY_MS);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 12,
    plannedDives: 1,
    priceCents: 1_000,
    ...extra,
  });
  if (!trip) throw new Error(`creating ${title} failed`);
  return trip;
}

async function party(db: AppDb, shop: Shop, tripId: string, friends: number, minors = false) {
  const tag = `${tripId.slice(0, 8)}-${friends}`;
  const outcome = await createBookingParty(db, [
    {
      actor: "public",
      shopId: shop.id,
      tripId,
      fullName: `Lead ${tag}`,
      email: `lead-${tag}@example.com`,
    },
    ...Array.from({ length: friends }, (_, index) => ({
      actor: "public" as const,
      shopId: shop.id,
      tripId,
      fullName: `Friend ${index} ${tag}`,
      minorDeclared: minors,
    })),
  ]);
  if (!outcome.ok) throw new Error(`party failed: ${outcome.reason}`);
  const [lead, ...rest] = outcome.bookings.map((booking) => booking.bookingId);
  if (!lead) throw new Error("party has no lead");
  return { lead, seats: [lead, ...rest] };
}

describe("readers that once asked per row", () => {
  it("reads a departure's recovery activities", async () => {
    const ctx = await countingShopContext();
    const { create, blowout } = await classroomFixture(ctx.uncounted, ctx.shop);
    let made = 1;
    const cost = await expectQueryCountInvariant(ctx, [1, 2, 4], async (size) => {
      for (; made < size; made += 1) {
        const next = await createRecoveryActivity(ctx.uncounted, {
          ...create,
          attemptId: randomUUID(),
          title: `Classroom ${made}`,
        });
        if (!next.ok) throw new Error(next.reason);
      }
      const rows = await readRecoveryActivities(ctx.db, ctx.shop.id, blowout.id);
      expect(rows).toHaveLength(size);
      expect(rows.every((row) => row.conflicts.length === size - 1)).toBe(true);
    });
    expect(cost).toBe(5);
  });

  it("reads a session's issued cards of every kind in one query", async () => {
    const ctx = await countingShopContext();
    await issuedCardsForTrip(ctx.db, ctx.shop.id, randomUUID());
    expect(ctx.count()).toBe(1);
  });

  it("previews a party's payment", async () => {
    const ctx = await countingShopContext();
    const trip = await departure(ctx.uncounted, ctx.shop, "Party", 30);
    const leads = new Map<number, string>();
    for (const size of [1, 2, 4])
      leads.set(size, (await party(ctx.uncounted, ctx.shop, trip.id, size)).lead);
    await expectQueryCountInvariant(ctx, [1, 2, 4], async (size) => {
      const leadBookingId = leads.get(size) ?? "";
      const preview = await previewPartyPayment(ctx.db, {
        shopId: ctx.shop.id,
        tripId: trip.id,
        leadBookingId,
        amountCents: 1_000,
      });
      expect(preview.kind).toBe("split");
    });
  });

  it("reads a lead's panel of children's seats, deposits paid", async () => {
    const ctx = await countingShopContext();
    const trip = await departure(ctx.uncounted, ctx.shop, "Family", 30);
    const leads = new Map<number, string>();
    for (const size of [1, 2, 4]) {
      const { lead, seats } = await party(ctx.uncounted, ctx.shop, trip.id, size, true);
      leads.set(size, lead);
      for (const bookingId of seats) {
        await setBookingPayment(ctx.uncounted, {
          shopId: ctx.shop.id,
          bookingId,
          status: "deposit_paid",
          amountCents: 500,
          currency: "usd",
          provider: "manual",
          method: "cash",
        });
      }
    }
    await expectQueryCountInvariant(ctx, [1, 2, 4], async (size) => {
      const seats = await issuePartySeatClaims(ctx.db, {
        shopId: ctx.shop.id,
        leadBookingId: leads.get(size) ?? "",
        issueClaims: false,
      });
      expect(seats).toHaveLength(size);
      expect(seats.every((seat) => seat.signForMinor)).toBe(true);
    });
  });

  it("reads a year of the Safety tab in the queries one month takes", async () => {
    const ctx = await countingShopContext({ history: true });
    const now = nowDate();
    const read = { shopId: ctx.shop.id, timeZone: ctx.shop.timezone, now };
    ctx.reset();
    await getSafetyMonth(ctx.db, { ...read, from: new Date("2000-01-01T00:00:00Z"), to: now });
    const month = ctx.count();
    ctx.reset();
    const lastYear = now.getUTCFullYear() - 1;
    await getSafetyYear(ctx.db, ctx.shop.id, lastYear, ctx.shop.timezone, now);
    expect(ctx.count()).toBeLessThanOrEqual(month);
  });

  it("looks for the one boat to offer a called-off seat past boats with no diver's place", async () => {
    const ctx = await countingShopContext();
    const db = ctx.uncounted;
    const off = await departure(db, ctx.shop, "Called off", 2);
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: ctx.shop.id,
      tripId: off.id,
      fullName: "Nora Quinn",
      email: "nora-batched@example.com",
    });
    if (!seat.ok) throw new Error(seat.reason);
    await setTripStatus(db, { shopId: ctx.shop.id, tripId: off.id, status: "cancelled" });
    const open = await departure(db, ctx.shop, "Open", 20);
    let full = 0;
    await expectQueryCountInvariant(ctx, [1, 2, 4], async (size) => {
      for (; full < size; full += 1) {
        const boat = await departure(db, ctx.shop, `Full of divers ${full}`, 5 + full);
        await db
          .update(tripsWithDeleted)
          .set({ diverCapacity: 1 })
          .where(eq(tripsWithDeleted.id, boat.id));
        const taken = await createBooking(db, {
          actor: "staff",
          shopId: ctx.shop.id,
          tripId: boat.id,
          fullName: `Taker ${full}`,
        });
        if (!taken.ok) throw new Error(taken.reason);
      }
      ctx.reset();
      const offer = await strandedMoveOffer(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: seat.bookingId,
        now: nowDate(),
      });
      expect(offer?.tripId).toBe(open.id);
    });
  });

  it("lists the shore and pool dives a blow-out may offer", async () => {
    const ctx = await countingShopContext();
    let made = 0;
    const cost = await expectQueryCountInvariant(ctx, [1, 2, 4], async (size) => {
      for (; made < size; made += 1)
        await departure(ctx.uncounted, ctx.shop, `Shore ${made}`, 3 + made, { diveMode: "shore" });
      const options = await listNonBoatOfferOptions(ctx.db, ctx.shop.id, nowDate());
      expect(options.filter((option) => option.title.startsWith("Shore ")).length).toBe(size);
    });
    expect(cost).toBeLessThanOrEqual(3);
  });

  it("lists a party refund with its seats", async () => {
    const ctx = await countingShopContext();
    const db = ctx.uncounted;
    await upsertShopStripeAccount(db, ctx.shop.id, "acct_batched");
    await setShopStripeAccountStatus(db, "acct_batched", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const provider = fakeCheckout();
    let refunds = 0;
    await expectQueryCountInvariant(ctx, [1, 2, 3], async (size) => {
      for (; refunds < size; refunds += 1) {
        const trip = await departure(db, ctx.shop, `Refunded ${refunds}`, 30 + refunds);
        const { seats } = await party(db, ctx.shop, trip.id, 1 + refunds);
        const start = await startBookingCheckout(
          db,
          {
            shopId: ctx.shop.id,
            tripId: trip.id,
            bookingIds: seats,
            customerEmail: "batched@example.com",
            successUrl: "https://diveday.example/return",
            cancelUrl: "https://diveday.example/cancel",
            describeLine: ({ tripTitle }) => tripTitle,
          },
          provider,
        );
        if (!start.ok) throw new Error("checkout start failed");
        const { stripeSessionId } = start.checkout;
        await markCheckoutPaidBySessionId(db, {
          stripeSessionId,
          expectedAccountId: "acct_batched",
          settledTotalCents: 1_000 * seats.length,
        });
        const paymentIntentId = `pi_batched_${refunds}`;
        await recordCheckoutPaymentIntent(db, { stripeSessionId, paymentIntentId });
        await recordStripeChargeRefund(db, {
          stripeAccountId: "acct_batched",
          paymentIntentId,
          amountRefundedCents: 500,
          chargeId: `ch_batched_${refunds}`,
          occurredAt: nowDate(),
        });
      }
      const held = await listUnattributedRefunds(ctx.db, ctx.shop.id);
      expect(held.map((refund) => refund.seats.length).sort()).toEqual(
        Array.from({ length: size }, (_, index) => index + 2),
      );
    });
  });

  it("names the charters sold on a course to its divers", async () => {
    const ctx = await countingShopContext();
    const db = ctx.uncounted;
    const [course] = await db
      .select()
      .from(courses)
      .where(
        and(
          eq(courses.shopId, ctx.shop.id),
          eq(courses.sourceTemplateSlug, "advanced-open-water-diver"),
        ),
      );
    const [instructor] = await db
      .select({ id: peopleWithRemoved.id })
      .from(personRoles)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, personRoles.personId))
      .where(and(eq(peopleWithRemoved.shopId, ctx.shop.id), eq(personRoles.role, "instructor")));
    if (!course || !instructor) throw new Error("seeded course missing");
    const session = await departure(db, ctx.shop, "Advanced session", 60, { courseId: course.id });
    await insertTripAssignment(db, {
      shopId: ctx.shop.id,
      tripId: session.id,
      personId: instructor.id,
    });
    const charter = await departure(db, ctx.shop, "Charter", 70);
    await upsertTripRequirements(db, {
      shopId: ctx.shop.id,
      tripId: charter.id,
      requiresWaiver: false,
      minimumCertificationLevel: "advanced_open_water",
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    const seats: { bookingId: string; personId: string }[] = [];
    for (let index = 0; index < 4; index += 1) {
      const person = await createPerson(db, {
        shopId: ctx.shop.id,
        fullName: `Student ${index}`,
        email: toEmail(`student-batched-${index}@example.com`),
        phone: null,
        origin: "import",
      });
      await insertCard(
        db,
        { shopId: ctx.shop.id, personId: person.id },
        {
          kind: "level",
          agency: "padi",
          level: "open_water",
          identifier: `OW-BATCHED-${index}`,
          status: "verified",
          reviewedAt: nowDate(),
          reviewedByPersonId: instructor.id,
        },
      );
      for (const tripId of [session.id, charter.id]) {
        const seat = await createBooking(db, {
          actor: "staff",
          shopId: ctx.shop.id,
          tripId,
          personId: person.id,
        });
        if (!seat.ok) throw new Error(seat.reason);
        if (tripId === session.id) seats.push({ bookingId: seat.bookingId, personId: person.id });
      }
    }
    await expectQueryCountInvariant(ctx, [1, 2, 4], async (size) => {
      const carried = await chartersRelyingOnCourseSeats(
        ctx.db,
        ctx.shop.id,
        session.id,
        seats.slice(0, size),
        nowDate(),
      );
      expect(carried.size).toBe(size);
    });
  });

  it("reads the catalog behind a shop's sites once when its unit changes", async () => {
    const ctx = await countingShopContext();
    ctx.reset();
    const outcome = await convertImportedSiteProseToUnit(ctx.db, ctx.shop.id, "feet", "meters");
    const reads = ctx.statements.filter((statement) => statement.startsWith("select"));
    expect(outcome.converted + outcome.leftAlone).toBeGreaterThan(0);
    expect(reads).toHaveLength(1);
  });
});
