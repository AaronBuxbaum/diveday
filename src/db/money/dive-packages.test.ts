import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  cancelBooking,
  confirmBookingIdentity,
  createBooking,
  createBookingParty,
} from "@/db/bookings/bookings";
import {
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  courses,
  divePackageEntitlements,
  orders,
  peopleWithRemoved,
  shops,
  tripsWithDeleted as tripsTable,
} from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import {
  consumeEntitlementsForBooking,
  countDivesSpentOnBooking,
  countSpendableDives,
  createDivePackage,
  deleteDivePackage,
  diverPackageBalance,
  grantPackageEntitlements,
  listDivePackages,
  listPackagesOnSale,
  listSpendableEntitlements,
  releaseEntitlementsForBooking,
  singleDivePriceOnSale,
  spendableDivesForTrip,
} from "./dive-packages";
import { upsertShopStripeAccount } from "./stripe-accounts";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const fileCtx = fileScopedShopContext();

async function packageContext() {
  const { db, shop } = fileCtx;
  const [person] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  const [booking] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(eq(bookings.shopId, shop.id))
    .limit(1);
  if (!person || !booking) throw new Error("seed missing a person or a booking");
  // The demo seed puts two packages on sale (src/db/seed/packages.ts). These
  // tests are about a shop's own price list from nothing, so they start from a
  // shop that has taken those off sale; the rows stay, as every delete does.
  for (const pkg of await listDivePackages(db, shop.id)) {
    await deleteDivePackage(db, shop.id, pkg.id);
  }

  await upsertShopStripeAccount(db, shop.id, "acct_test");
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: person.id,
      description: "Ten-dive package",
      // Paid: an entitlement is only spendable while its order still backs it.
      status: "paid",
      paidAt: nowDate(),
      totalCents: 90_000,
      amountPaidCents: 90_000,
      currency: "usd",
      stripeAccountId: "acct_test",
      stripeCustomerId: "cus_test",
      stripeInvoiceId: "in_test",
    })
    .returning();
  if (!order) throw new Error("order insert returned no row");
  return { db, shop, person, booking, order };
}

async function consumeOneEntitlement(
  db: Parameters<typeof consumeEntitlementsForBooking>[0],
  input: Omit<Parameters<typeof consumeEntitlementsForBooking>[1], "trip"> & {
    trip: { courseId: string | null };
  },
) {
  const rows = await consumeEntitlementsForBooking(db, {
    ...input,
    trip: { ...input.trip, plannedDives: 1 },
  });
  return rows[0] ?? null;
}

describe("a shop's package price list", () => {
  it("keeps a diver's dives when the shop stops selling the product", async () => {
    // The softness is load-bearing here rather than conventional: the
    // entitlements reference the package row and must outlive it. A diver who
    // paid for ten dives does not lose them because the shop changed its menu.
    const { db, shop, person, order } = await packageContext();
    const pkg = await createDivePackage(db, {
      shopId: shop.id,
      name: "Retired five-pack",
      diveCount: 5,
      priceCents: 45_000,
      scope: "all",
      validUntil: null,
    });
    if (!pkg) throw new Error("package insert returned no row");
    await grantPackageEntitlements(db, {
      shopId: shop.id,
      packageId: pkg.id,
      personId: person.id,
      orderId: order.id,
      diveCount: 5,
      validUntil: null,
    });

    await deleteDivePackage(db, shop.id, pkg.id);

    expect(await listDivePackages(db, shop.id)).toHaveLength(0);
    expect(await countSpendableDives(db, shop.id, person.id)).toBe(5);
  });

  it("offers divers only what has not lapsed", async () => {
    const { db, shop } = await packageContext();
    for (const [name, validUntil] of [
      ["Open card", null],
      ["Season card", "2999-12-31"],
      ["Last season", "2020-12-31"],
    ] as const) {
      await createDivePackage(db, {
        shopId: shop.id,
        name,
        diveCount: 5,
        priceCents: 40_000,
        scope: "fun_dives",
        validUntil,
      });
    }
    expect((await listPackagesOnSale(db, shop.id)).map((pkg) => pkg.name).sort()).toEqual([
      "Open card",
      "Season card",
    ]);
  });

  it("compares a package with the per-tank price of the public fun dives on sale (#4388)", async () => {
    const { db, shop } = fileCtx;
    const rows = await db
      .select({ id: tripsTable.id })
      .from(tripsTable)
      .where(eq(tripsTable.shopId, shop.id));
    await db.update(tripsTable).set({ priceCents: null }).where(eq(tripsTable.shopId, shop.id));
    expect(await singleDivePriceOnSale(db, shop.id, new Date(0))).toBeNull();

    const [a, b, priv, course] = rows;
    if (!a || !b || !priv || !course) throw new Error("seed needs four departures");
    const fun = { status: "scheduled" as const, isPrivate: false, courseId: null, deletedAt: null };
    await db
      .update(tripsTable)
      .set({ ...fun, priceCents: 9500, plannedDives: 2 })
      .where(eq(tripsTable.id, a.id));
    await db
      .update(tripsTable)
      .set({ ...fun, priceCents: 9500, plannedDives: 2 })
      .where(eq(tripsTable.id, b.id));
    // A private charter at a lower price is not what a stranger pays.
    await db
      .update(tripsTable)
      .set({ ...fun, isPrivate: true, priceCents: 2000, plannedDives: 1 })
      .where(eq(tripsTable.id, priv.id));
    // Nor is a course, whose price carries instruction.
    const [someCourse] = await db
      .select({ id: courses.id })
      .from(courses)
      .where(eq(courses.shopId, shop.id))
      .limit(1);
    if (!someCourse) throw new Error("seed needs a course");
    await db
      .update(tripsTable)
      .set({ ...fun, courseId: someCourse.id, priceCents: 2000, plannedDives: 1 })
      .where(eq(tripsTable.id, course.id));
    expect(await singleDivePriceOnSale(db, shop.id, new Date(0))).toBe(4750);
  });

  it("sells nothing while dive packages are switched off, and keeps every dive bought", async () => {
    const { db, shop } = await packageContext();
    await createDivePackage(db, {
      shopId: shop.id,
      name: "Open card",
      diveCount: 5,
      priceCents: 40_000,
      scope: "fun_dives",
      validUntil: null,
    });
    await db.update(shops).set({ divePackagesEnabled: false }).where(eq(shops.id, shop.id));
    expect(await listPackagesOnSale(db, shop.id)).toEqual([]);
    expect(await listDivePackages(db, shop.id)).toHaveLength(1);
    await db.update(shops).set({ divePackagesEnabled: true }).where(eq(shops.id, shop.id));
    expect(await listPackagesOnSale(db, shop.id)).toHaveLength(1);
  });
});

describe("selling and spending a package", () => {
  async function sold(over: { diveCount?: number; scope?: "all" | "fun_dives" } = {}) {
    const ctx = await packageContext();
    const pkg = await createDivePackage(ctx.db, {
      shopId: ctx.shop.id,
      name: "Ten dives",
      diveCount: over.diveCount ?? 10,
      priceCents: 90_000,
      scope: over.scope ?? "all",
      validUntil: null,
    });
    if (!pkg) throw new Error("package insert returned no row");
    await grantPackageEntitlements(ctx.db, {
      shopId: ctx.shop.id,
      packageId: pkg.id,
      personId: ctx.person.id,
      orderId: ctx.order.id,
      diveCount: over.diveCount ?? 10,
      validUntil: null,
    });
    return { ...ctx, pkg };
  }

  it("grants one row per dive, all against the one order", async () => {
    // Sharing the order is what makes "refund the whole package" a question
    // that can be asked of the data.
    const { db, shop, person, order } = await sold();
    const held = await listSpendableEntitlements(db, shop.id, person.id);
    expect(held).toHaveLength(10);

    const rows = await db
      .select({ orderId: divePackageEntitlements.orderId })
      .from(divePackageEntitlements)
      .where(eq(divePackageEntitlements.personId, person.id));
    expect(new Set(rows.map((row) => row.orderId))).toEqual(new Set([order.id]));
  });

  it("spends exactly one dive on a booking, and hands it back on release", async () => {
    const { db, shop, person, booking } = await sold();

    const consumed = await consumeOneEntitlement(db, {
      shopId: shop.id,
      personId: person.id,
      bookingId: booking.id,
      trip: { courseId: null },
    });

    expect(consumed?.bookingId).toBe(booking.id);
    expect(await countSpendableDives(db, shop.id, person.id)).toBe(9);

    // Undoing a link, never crediting an amount — so it cannot round, drift, or
    // give back more than it took.
    const [released] = await releaseEntitlementsForBooking(db, shop.id, booking.id);
    expect(released?.id).toBe(consumed?.id);
    expect(await countSpendableDives(db, shop.id, person.id)).toBe(10);
  });

  it("returns null rather than throwing when the diver has no covering dive", async () => {
    // Not a failure: a diver with nothing left simply pays the ordinary way.
    const { db, shop, person, booking } = await sold({ scope: "fun_dives" });

    const consumed = await consumeOneEntitlement(db, {
      shopId: shop.id,
      personId: person.id,
      bookingId: booking.id,
      trip: { courseId: "a-course" },
    });

    expect(consumed).toBeNull();
    expect(await countSpendableDives(db, shop.id, person.id)).toBe(10);
  });

  it("never lets one booking eat more than its planned tanks", async () => {
    // Repeated booking-path calls must not spend a second tank after the
    // booking already has its planned coverage.
    const { db, shop, person, booking } = await sold();
    await consumeOneEntitlement(db, {
      shopId: shop.id,
      personId: person.id,
      bookingId: booking.id,
      trip: { courseId: null },
    });

    await expect(
      consumeOneEntitlement(db, {
        shopId: shop.id,
        personId: person.id,
        bookingId: booking.id,
        trip: { courseId: null },
      }),
    ).resolves.toBeNull();

    expect(await countSpendableDives(db, shop.id, person.id)).toBe(9);
  });

  it("tells staff how many of the package's dives are left, and nothing once lapsed", async () => {
    const { db, shop, person, booking } = await sold();
    expect(await diverPackageBalance(db, shop.id, person.id)).toEqual({ left: 10, of: 10 });
    await consumeEntitlementsForBooking(db, {
      shopId: shop.id,
      personId: person.id,
      bookingId: booking.id,
      trip: { courseId: null, plannedDives: 1 },
    });
    expect(await diverPackageBalance(db, shop.id, person.id)).toEqual({ left: 9, of: 10 });
    await db
      .update(divePackageEntitlements)
      .set({ expiresAt: new Date("2030-01-01T00:00:00Z") })
      .where(eq(divePackageEntitlements.personId, person.id));
    // Lapsed dives are not dives left.
    const later = new Date("2030-02-01T00:00:00Z");
    expect(await diverPackageBalance(db, shop.id, person.id, later)).toBeNull();
  });

  it("never reads another shop's package for the balance", async () => {
    const { db, person } = await sold();
    expect(await diverPackageBalance(db, crypto.randomUUID(), person.id)).toBeNull();
  });

  it("spends one dive per tank, and counts what the booking spent (H-20261014-package-dive-is-a)", async () => {
    // A package dive is one tank: a two-tank boat takes two of the five, and
    // /ready says "Uses 2 package dives (3 left)" from this count.
    const { db, shop, person, booking } = await sold({ diveCount: 5 });
    expect(await countDivesSpentOnBooking(db, shop.id, booking.id)).toBe(0);
    await consumeEntitlementsForBooking(db, {
      shopId: shop.id,
      personId: person.id,
      bookingId: booking.id,
      trip: { courseId: null, plannedDives: 2 },
    });
    expect(await countDivesSpentOnBooking(db, shop.id, booking.id)).toBe(2);
    expect(await countSpendableDives(db, shop.id, person.id)).toBe(3);
    // Another shop asking about the same booking id sees nothing.
    expect(
      await countDivesSpentOnBooking(db, "00000000-0000-4000-8000-000000000000", booking.id),
    ).toBe(0);
  });

  it("releases nothing for a booking that consumed nothing", async () => {
    const { db, shop, booking } = await sold();
    expect(await releaseEntitlementsForBooking(db, shop.id, booking.id)).toEqual([]);
  });

  it("stops counting a dive at the shop's midnight after its last day", async () => {
    const { db, shop, person, order } = await packageContext();
    const pkg = await createDivePackage(db, {
      shopId: shop.id,
      name: "Week pass",
      diveCount: 3,
      priceCents: 30_000,
      scope: "all",
      validUntil: "2026-08-31",
    });
    if (!pkg) throw new Error("package insert returned no row");
    const purchasedAt = new Date("2026-08-24T14:32:00.000Z");
    await grantPackageEntitlements(db, {
      shopId: shop.id,
      packageId: pkg.id,
      personId: person.id,
      orderId: order.id,
      diveCount: 3,
      validUntil: "2026-08-31",
      purchasedAt,
    });

    expect(await countSpendableDives(db, shop.id, person.id, purchasedAt)).toBe(3);
    const lastEveningInKeyLargo = new Date("2026-09-01T03:59:00.000Z");
    expect(await countSpendableDives(db, shop.id, person.id, lastEveningInKeyLargo)).toBe(3);
    const afterLapse = new Date("2026-09-01T04:00:00.000Z");
    expect(await countSpendableDives(db, shop.id, person.id, afterLapse)).toBe(0);
  });
});

/**
 * **The whole point, end to end**: a diver with a prepaid dive books a covered
 * departure, the seat settles as paid through the gate every other path
 * converges on, and cancelling hands the dive back.
 *
 * There is deliberately no second path to "paid" — `PAYMENT_CLEARED` is what
 * readiness, the manifest and the check-in counter all consult, and a fourth
 * spelling of that fact is how three surfaces come to disagree
 * (ADR 20260822-a-package-is-entitlements-not-money).
 */
describe("booking a departure with a package", () => {
  async function diverHoldingDives(scope: "all" | "fun_dives" = "all") {
    const { db, shop } = fileCtx;
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("seed has no staff");
    const pkg = await createDivePackage(db, {
      shopId: shop.id,
      name: "Ten dives",
      diveCount: 10,
      priceCents: 90_000,
      scope,
      validUntil: null,
    });
    if (!pkg) throw new Error("package insert returned no row");
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const trip = trips.find((row) => row.title.startsWith("Two-Tank Reef — Molasses"));
    if (!trip) throw new Error("demo reef trip missing");
    return { db, shop, staff, pkg, trip };
  }

  async function grantTo(
    db: Awaited<ReturnType<typeof seededShopContext>>["db"],
    shopId: string,
    personId: string,
    packageId: string,
  ) {
    await upsertShopStripeAccount(db, shopId, "acct_test");
    const [order] = await db
      .insert(orders)
      .values({
        shopId,
        personId,
        createdByPersonId: personId,
        description: "Ten-dive package",
        status: "paid",
        paidAt: nowDate(),
        totalCents: 90_000,
        amountPaidCents: 90_000,
        currency: "usd",
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_test",
        stripeInvoiceId: "in_test",
      })
      .returning();
    if (!order) throw new Error("order insert returned no row");
    await grantPackageEntitlements(db, {
      shopId,
      packageId,
      personId,
      orderId: order.id,
      diveCount: 10,
      validUntil: null,
    });
  }

  it("settles the seat as paid and spends exactly one dive", async () => {
    const { db, shop, pkg, trip } = await diverHoldingDives();
    // Book once to mint the person, then give them the package, then book the
    // second seat — the one the package pays for.
    const first = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Pia Packages",
        email: "pia-packages@example.com",
      },
    ]);
    if (!first.ok) throw new Error(`booking failed: ${first.reason}`);
    const personId = first.bookings[0].personId;
    await grantTo(db, shop.id, personId, pkg.id);
    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);

    // A *different* departure: the first booking exists to mint the person, and
    // re-booking the same trip updates that row rather than creating a seat.
    // From *now*, not the epoch: the epoch form returns departures that have
    // already sailed, and booking one is refused as unavailable.
    const second = (await upcomingTripsWithCounts(db, shop.id)).find(
      (row) => row.id !== trip.id && row.courseId === null && row.capacity > row.booked,
    );
    if (!second) throw new Error("seed has no second open fun-dive departure");
    const covered = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: second.id,
        fullName: "Pia Packages",
        email: "pia-packages@example.com",
      },
    ]);
    if (!covered.ok) throw new Error(`booking failed: ${covered.reason}`);
    const bookingId = covered.bookings[0].bookingId;

    // Through the one gate, not a status written beside it.
    const [payment] = await db
      .select({ status: bookingPayments.status, provider: bookingPayments.provider })
      .from(bookingPayments)
      .where(eq(bookingPayments.bookingId, bookingId));
    expect(payment?.status).toBe("paid");
    expect(payment?.provider).toBe("dive_package");
    const [event] = await db
      .select({ operation: bookingPaymentEvents.operation })
      .from(bookingPaymentEvents)
      .where(eq(bookingPaymentEvents.bookingId, bookingId))
      .orderBy(bookingPaymentEvents.createdAt);
    expect(event?.operation).toBe("package_consumed");
    expect(await countSpendableDives(db, shop.id, personId)).toBe(8);

    // ...and cancelling hands it back.
    await cancelBooking(db, shop.id, bookingId);
    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
  });

  it("changes nothing for a shop that sells no packages", async () => {
    // Opt-in by presence: the whole feature is invisible until a shop defines
    // its first package, and a booking must pay the ordinary way.
    const { db, shop } = fileCtx;
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const trip = trips.find((row) => row.title.startsWith("Two-Tank Reef — Molasses"));
    if (!trip) throw new Error("demo reef trip missing");

    const booked = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Nora Nopackage",
        email: "nora-nopackage@example.com",
      },
    ]);
    if (!booked.ok) throw new Error(`booking failed: ${booked.reason}`);

    const payments = await db
      .select({ status: bookingPayments.status })
      .from(bookingPayments)
      .where(eq(bookingPayments.bookingId, booked.bookings[0].bookingId));
    expect(payments).toHaveLength(0);
  });
});

/**
 * **A stranger must not be able to spend a diver's prepaid dives.**
 *
 * `identityUnconfirmed` is set when a public booking reuses an existing person
 * by email but the submitted *name* disagrees — a possible shared-inbox or
 * different-human signal (H-20260724-one-person-per-email). `persistDeclaration` already refuses to write
 * a certification claim in that state, on the grounds that a statement made
 * under a disagreeing name is not provably about that person.
 *
 * Spending that person's prepaid property is the same act with a worse failure:
 * anyone who knows a regular's email could book seats in their name on the
 * public form and drain their package, and the victim's only notice would be a
 * balance nothing renders.
 */
describe("a booking made under an unconfirmed identity", () => {
  it("never spends the matched diver's dives", async () => {
    const { db, shop } = fileCtx;
    const [staffPerson] = await listStaff(db, shop.id);
    if (!staffPerson) throw new Error("seed has no staff");
    const pkg = await createDivePackage(db, {
      shopId: shop.id,
      name: "Ten dives",
      diveCount: 10,
      priceCents: 90_000,
      scope: "all",
      validUntil: null,
    });
    if (!pkg) throw new Error("package insert returned no row");
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const trip = trips.find((row) => row.courseId === null && row.capacity > row.booked);
    if (!trip) throw new Error("seed has no open fun-dive departure");

    // The regular, booked once so they exist, then given their package.
    const regular = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Rosa Regular",
        email: "rosa-regular@example.com",
      },
    ]);
    if (!regular.ok) throw new Error(`booking failed: ${regular.reason}`);
    const personId = regular.bookings[0].personId;
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId,
        createdByPersonId: staffPerson.person.id,
        description: "Ten-dive package",
        status: "paid",
        paidAt: nowDate(),
        totalCents: 90_000,
        amountPaidCents: 90_000,
        currency: "usd",
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_test",
        stripeInvoiceId: "in_test",
      })
      .returning();
    if (!order) throw new Error("order insert returned no row");
    await grantPackageEntitlements(db, {
      shopId: shop.id,
      packageId: pkg.id,
      personId,
      orderId: order.id,
      diveCount: 10,
      validUntil: null,
    });

    // Someone else, on the public form, using the regular's email under a
    // different name — which is exactly what raises `identityUnconfirmed`.
    const second = trips.find(
      (row) => row.id !== trip.id && row.courseId === null && row.capacity > row.booked,
    );
    if (!second) throw new Error("seed has no second open fun-dive departure");
    const impostor = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: second.id,
        fullName: "Someone Else Entirely",
        email: "rosa-regular@example.com",
      },
    ]);
    if (!impostor.ok) throw new Error(`booking failed: ${impostor.reason}`);

    // The seat exists — this is not a refusal, and the shop still gets the
    // booking. What did not happen is the spend.
    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
    const payments = await db
      .select({ status: bookingPayments.status })
      .from(bookingPayments)
      .where(eq(bookingPayments.bookingId, impostor.bookings[0].bookingId));
    expect(payments).toHaveLength(0);
  });
});

/**
 * **The withheld dives arrive when the shop says who this is.**
 *
 * The refusal above is about a stranger; this is about the regular. A diver the
 * shop has carded fifteen times walks up, the staffer types their name, and the
 * counter's prompt offers the row it found — `lower(full_name) = lower(typed)`
 * or `similarity() > 0.4` (`findSimilarDivers`). A spelling that
 * disagrees raises `identity_unconfirmed`, coverage is withheld, and the seat
 * reads as owing money.
 *
 * Clearing the flag used to leave it there: nothing re-ran, so the ten-dive
 * regular was asked for the fare on a departure their package covers, and no
 * later tap gave it back (`dive-domain-expert`, the RFH-07 layer). The confirm
 * settles it now, inside the confirm's own transaction.
 */
describe("confirming a name-match seat's identity", () => {
  async function regularSeatedFromThePrompt() {
    const { db, shop } = fileCtx;
    const [staffPerson] = await listStaff(db, shop.id);
    if (!staffPerson) throw new Error("seed has no staff");
    const pkg = await createDivePackage(db, {
      shopId: shop.id,
      name: "Ten dives",
      diveCount: 10,
      priceCents: 90_000,
      scope: "all",
      validUntil: null,
    });
    if (!pkg) throw new Error("package insert returned no row");
    const open = await upcomingTripsWithCounts(db, shop.id);
    const first = open.find((row) => row.courseId === null && row.capacity > row.booked);
    const second = open.find(
      (row) => row.courseId === null && row.capacity > row.booked && row.id !== first?.id,
    );
    if (!first || !second) throw new Error("seed has no two open fun-dive departures");

    const regular = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: first.id,
        fullName: "Rosa Regular",
        email: "rosa-confirmed@example.com",
      },
    ]);
    if (!regular.ok) throw new Error(`booking failed: ${regular.reason}`);
    const personId = regular.bookings[0].personId;

    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId,
        createdByPersonId: staffPerson.person.id,
        description: "Ten-dive package",
        status: "paid",
        paidAt: nowDate(),
        totalCents: 90_000,
        amountPaidCents: 90_000,
        currency: "usd",
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_test",
        stripeInvoiceId: "in_test",
      })
      .returning();
    if (!order) throw new Error("order insert returned no row");
    await grantPackageEntitlements(db, {
      shopId: shop.id,
      packageId: pkg.id,
      personId,
      orderId: order.id,
      diveCount: 10,
      validUntil: null,
    });

    // The counter: the staffer misspells the name, taps the row the prompt
    // offered, and the seat lands identity-unconfirmed.
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: second.id,
      personId,
      fromNameMatch: { typedName: "Rosa Reguler" },
    });
    if (!seat.ok) throw new Error(`name-match seating failed: ${seat.reason}`);
    expect(seat.identityUnconfirmed).toBe(true);

    // Nothing spent, nothing settled — this is the seat the diver is being
    // asked to pay for.
    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
    expect(
      await db
        .select({ status: bookingPayments.status })
        .from(bookingPayments)
        .where(eq(bookingPayments.bookingId, seat.bookingId)),
    ).toHaveLength(0);

    const [trip] = await db
      .select({ plannedDives: tripsTable.plannedDives })
      .from(tripsTable)
      .where(eq(tripsTable.id, second.id))
      .limit(1);
    if (!trip) throw new Error("departure vanished");

    return { db, shop, staffPerson, personId, seat, plannedDives: trip.plannedDives };
  }

  it("spends the package and settles the seat, like any other package seat", async () => {
    const { db, shop, staffPerson, personId, seat, plannedDives } =
      await regularSeatedFromThePrompt();

    expect(
      await confirmBookingIdentity(db, {
        shopId: shop.id,
        bookingId: seat.bookingId,
        actorPersonId: staffPerson.person.id,
      }),
    ).toBe(true);

    expect(await countSpendableDives(db, shop.id, personId)).toBe(10 - plannedDives);
    const [payment] = await db
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.bookingId, seat.bookingId));
    expect(payment).toMatchObject({
      status: "paid",
      amountCents: 0,
      provider: "dive_package",
    });
  });

  it("leaves a fare the desk already took alone, and the dives with it", async () => {
    // The guard on `settleConfirmedPackageCoverage`. A staffer who collected
    // the money before reading the blocker has a seat that is already settled;
    // applying the package on top would spend the diver's dives as well as
    // their cash, and overwrite the record that they handed it over. Handing
    // it back needs a refund path this does not have.
    const { db, shop, staffPerson, personId, seat } = await regularSeatedFromThePrompt();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seat.bookingId,
      status: "paid",
      amountCents: 12_000,
      currency: "usd",
    });

    expect(
      await confirmBookingIdentity(db, {
        shopId: shop.id,
        bookingId: seat.bookingId,
        actorPersonId: staffPerson.person.id,
      }),
    ).toBe(true);

    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
    const [payment] = await db
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.bookingId, seat.bookingId));
    expect(payment).toMatchObject({ status: "paid", amountCents: 12_000, provider: null });
  });

  it("spends nothing on a seat that has been taken off the roster", async () => {
    // The action takes a booking id off the form and a cancelled row can still
    // carry the flag. Nobody's package pays for a seat nobody is on.
    const { db, shop, staffPerson, personId, seat } = await regularSeatedFromThePrompt();
    await cancelBooking(db, shop.id, seat.bookingId);

    expect(
      await confirmBookingIdentity(db, {
        shopId: shop.id,
        bookingId: seat.bookingId,
        actorPersonId: staffPerson.person.id,
      }),
    ).toBe(true);

    expect(await countSpendableDives(db, shop.id, personId)).toBe(10);
  });

  /**
   * **The fare stands, so the desk is told first** (H-20260916-unconfirmed-identity-withhold-cost).
   * The
   * case above is not unwound; the roster's payment control instead reads
   * this, so a staffer about to take money for the held seat sees that the
   * diver it was matched to holds dives this trip could take.
   */
  it("tells the payment control about the dives while the seat waits, and stops once spent", async () => {
    const { db, shop, staffPerson, personId, seat, plannedDives } =
      await regularSeatedFromThePrompt();
    const [held] = await db
      .select({ courseId: tripsTable.courseId })
      .from(bookings)
      .innerJoin(tripsTable, eq(tripsTable.id, bookings.tripId))
      .where(eq(bookings.id, seat.bookingId));
    if (!held) throw new Error("the held seat vanished");

    const before = await spendableDivesForTrip(db, shop.id, [personId], held);
    expect(before.get(personId)).toBe(10);

    await confirmBookingIdentity(db, {
      shopId: shop.id,
      bookingId: seat.bookingId,
      actorPersonId: staffPerson.person.id,
    });

    const after = await spendableDivesForTrip(db, shop.id, [personId], held);
    expect(after.get(personId)).toBe(10 - plannedDives);
  });

  it("says nothing of a package whose order was refunded", async () => {
    const { db, shop, personId, seat } = await regularSeatedFromThePrompt();
    await db
      .update(orders)
      .set({
        status: "refunded",
        amountPaidCents: 0,
        refundedCents: sql`total_cents`,
        refundedAt: nowDate(),
      })
      .where(eq(orders.personId, personId));
    const [held] = await db
      .select({ courseId: tripsTable.courseId })
      .from(bookings)
      .innerJoin(tripsTable, eq(tripsTable.id, bookings.tripId))
      .where(eq(bookings.id, seat.bookingId));
    if (!held) throw new Error("the held seat vanished");

    const dives = await spendableDivesForTrip(db, shop.id, [personId], held);
    expect(dives.has(personId)).toBe(false);
  });
});
