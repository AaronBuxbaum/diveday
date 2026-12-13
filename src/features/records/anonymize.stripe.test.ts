import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { listUnfinished } from "@/db/platform/unfinished";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  orders,
  peopleWithRemoved,
  personRoles,
  processorErasureObligations,
  tripsWithDeleted,
} from "@/db/schema/index";
import type { DeleteCustomerResult } from "@/lib/money/payments/customers";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertTip } from "@/test/tips";
import { anonymizeDiver } from "./anonymize";

const fileCtx = fileScopedShopContext({ history: true });

async function erasureFixtures() {
  const { db, shop } = fileCtx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  if (!owner) throw new Error("expected the seeded owner");
  return { db, shop, owner };
}

/**
 * The erasure ledger used to read `orders` and nothing else, so a diver who
 * only ever tipped — or who paid through a checkout that never became an
 * order — was erased locally and left no trace of what Stripe still held
 * (ADR 20260803-processor-erasure-obligations).
 *
 * A Checkout Session is a snapshot: Stripe can expire one but rewrites neither
 * `customer_email` nor `customer_details`, so it is owed manually like an
 * invoice. The Customer beside it is raised only when Stripe reported minting
 * one, because `customer_creation: "if_required"` means most sessions mint
 * none.
 */
describe("anonymizeDiver — the Stripe objects that live outside orders (issue #1621)", () => {
  /** A provider that answers the same way every time and counts its calls. */
  function providerReturning(result: DeleteCustomerResult) {
    return { deleteCustomer: vi.fn().mockResolvedValue(result) };
  }

  async function obligationsFor(
    db: Awaited<ReturnType<typeof erasureFixtures>>["db"],
    shopId: string,
  ) {
    const rows = await db
      .select()
      .from(processorErasureObligations)
      .where(eq(processorErasureObligations.shopId, shopId));
    return rows.map((row) => `${row.target}:${row.externalId}`).sort();
  }

  async function seededTripId(
    db: Awaited<ReturnType<typeof erasureFixtures>>["db"],
    shopId: string,
  ) {
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shopId))
      .orderBy(tripsWithDeleted.id)
      .limit(1);
    if (!trip) throw new Error("expected a seeded departure");
    return trip.id;
  }

  it("raises the session and the customer for a diver who only ever tipped", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Tipping Tomás", email: "tomas@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });
    const [booking] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: await seededTripId(db, shop.id),
        personId: diver.id,
      })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("fixture insert failed");
    await insertTip(db, {
      shopId: shop.id,
      bookingId: booking.id,
      stripeAccountId: "acct_test",
      stripeSessionId: "cs_tip",
      stripeCustomerId: "cus_tip",
      currency: "usd",
      amountCents: 2000,
      checkoutUrl: "https://checkout.stripe.com/c/pay/cs_tip",
    });
    const provider = providerReturning({ status: "deleted" });

    const result = await anonymizeDiver(
      db,
      { shopId: shop.id, personId: diver.id, actorPersonId: owner.id },
      { customerProvider: provider },
    );
    expect(result.ok).toBe(true);

    // No order, so no invoice snapshot — the ledger names exactly the two
    // objects this tip put at Stripe.
    expect(await obligationsFor(db, shop.id)).toEqual([
      "stripe_checkout_session_snapshot:cs_tip",
      "stripe_customer:cus_tip",
    ]);
    expect(provider.deleteCustomer).toHaveBeenCalledWith(
      "acct_test",
      "cus_tip",
      expect.stringContaining(":customer-delete"),
    );
    // The session is the manual half: nothing automated reaches it.
    const owed = await listUnfinished(db, shop.id, "processor_erasure");
    expect(owed.map((row) => row.target)).toEqual(["stripe_checkout_session_snapshot"]);
  });

  it("raises no customer obligation for a tip Stripe never minted one for", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Abandoned Ama", email: "ama@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });
    const [booking] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: await seededTripId(db, shop.id),
        personId: diver.id,
      })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("fixture insert failed");
    await insertTip(db, {
      shopId: shop.id,
      bookingId: booking.id,
      stripeAccountId: "acct_test",
      stripeSessionId: "cs_abandoned",
      // Null, because `customer_creation: "if_required"` created none. An
      // obligation raised here would point an owner at an object that never
      // existed.
      stripeCustomerId: null,
      currency: "usd",
      amountCents: 1500,
      // The link is already gone, which is the case the separate read exists
      // for: the `checkoutUrl` UPDATE would not have returned this row.
      checkoutUrl: null,
    });
    const provider = providerReturning({ status: "deleted" });

    await anonymizeDiver(
      db,
      { shopId: shop.id, personId: diver.id, actorPersonId: owner.id },
      { customerProvider: provider },
    );

    expect(await obligationsFor(db, shop.id)).toEqual([
      "stripe_checkout_session_snapshot:cs_abandoned",
    ]);
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
  });

  it("still owes the session snapshot for a completed checkout with no customer pointer", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Settled Sanne", email: "sanne@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });
    const tripId = await seededTripId(db, shop.id);
    const [booking] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId, personId: diver.id })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("fixture insert failed");
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId,
        status: "completed",
        completedAt: nowDate(),
        stripeAccountId: "acct_test",
        stripeSessionId: "cs_pre_column",
        stripeCustomerId: null,
        currency: "usd",
        amountPerDiverCents: 12000,
        totalCents: 12000,
        customerEmail: "sanne@example.com",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_pre_column",
      })
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (!checkout) throw new Error("fixture insert failed");
    await db
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: booking.id });
    const provider = providerReturning({ status: "deleted" });

    await anonymizeDiver(
      db,
      { shopId: shop.id, personId: diver.id, actorPersonId: owner.id },
      { customerProvider: provider },
    );

    // H-20260815-no-legacy is why there is no backfill, and this is why that is survivable: the
    // session snapshot is owed for every session row whatever this column says,
    // so the owner still files Stripe's data-deletion request rather than being
    // told nothing is owed. The automated customer delete is the half genuinely
    // lost for such a row.
    expect(await obligationsFor(db, shop.id)).toEqual([
      "stripe_checkout_session_snapshot:cs_pre_column",
    ]);
    expect(provider.deleteCustomer).not.toHaveBeenCalled();
  });

  it("raises a checkout this diver paid for but holds no seat on", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [payer] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Paying Priya", email: "priya@example.com" })
      .returning({ id: peopleWithRemoved.id });
    const [traveller] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Traveling Tom", email: "tom@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!payer || !traveller) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: payer.id, role: "diver" });
    const tripId = await seededTripId(db, shop.id);
    const [theirSeat] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId, personId: traveller.id })
      .returning({ id: bookings.id });
    if (!theirSeat) throw new Error("fixture insert failed");
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId,
        stripeAccountId: "acct_test",
        stripeSessionId: "cs_party",
        stripeCustomerId: "cus_party",
        currency: "usd",
        amountPerDiverCents: 12000,
        totalCents: 12000,
        customerEmail: "priya@example.com",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_party",
      })
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (!checkout) throw new Error("fixture insert failed");
    await db
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: theirSeat.id });
    const provider = providerReturning({ status: "deleted" });

    await anonymizeDiver(
      db,
      { shopId: shop.id, personId: payer.id, actorPersonId: owner.id },
      { customerProvider: provider },
    );

    // The booking join cannot see this checkout at all — the address sweep is
    // the only handle, and it is the one that now feeds the ledger.
    expect(await obligationsFor(db, shop.id)).toEqual([
      "stripe_checkout_session_snapshot:cs_party",
      "stripe_customer:cus_party",
    ]);
  });

  it("clears the hosted page on a party checkout this diver paid for but holds no seat on", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [payer] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Paying Pilar", email: "pilar@example.com" })
      .returning({ id: peopleWithRemoved.id });
    const [traveller] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Traveling Theo", email: "theo@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!payer || !traveller) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: payer.id, role: "diver" });
    const tripId = await seededTripId(db, shop.id);
    const [theirSeat] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId, personId: traveller.id })
      .returning({ id: bookings.id });
    if (!theirSeat) throw new Error("fixture insert failed");
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId,
        stripeAccountId: "acct_test",
        stripeSessionId: "cs_pilar_party",
        stripeCustomerId: "cus_pilar_party",
        currency: "usd",
        amountPerDiverCents: 12000,
        totalCents: 12000,
        customerEmail: "pilar@example.com",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_pilar_party",
      })
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (!checkout) throw new Error("fixture insert failed");
    await db
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: theirSeat.id });

    await anonymizeDiver(
      db,
      { shopId: shop.id, personId: payer.id, actorPersonId: owner.id },
      { customerProvider: providerReturning({ status: "deleted" }) },
    );

    const [erased] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    expect(erased?.customerEmail).toBeNull();
    expect(erased?.checkoutUrl).toBeNull();
    // The bystander keeps everything of his own: his record, his seat, and the
    // row itself, which is the shop's evidence that money was asked for. What
    // he loses is the link, which is the cost the sweep's comment promises.
    expect(erased?.status).toBe("pending");
    const [bystander] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, traveller.id));
    expect(bystander?.email).toBe("theo@example.com");
    expect(bystander?.anonymizedAt).toBeNull();
  });

  it("folds one customer object reached twice into a single obligation", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Repeat Rina", email: "rina@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });
    const tripId = await seededTripId(db, shop.id);
    const [booking] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId, personId: diver.id })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("fixture insert failed");
    await db.insert(orders).values({
      shopId: shop.id,
      personId: diver.id,
      createdByPersonId: owner.id,
      currency: "usd",
      totalCents: 18000,
      stripeAccountId: "acct_test",
      stripeCustomerId: "cus_rina",
      stripeInvoiceId: "in_rina",
    });
    await insertTip(db, {
      shopId: shop.id,
      bookingId: booking.id,
      stripeAccountId: "acct_test",
      stripeSessionId: "cs_rina",
      // The same returning diver, so Stripe reused the customer object her
      // order already named.
      stripeCustomerId: "cus_rina",
      currency: "usd",
      amountCents: 2500,
      checkoutUrl: "https://checkout.stripe.com/c/pay/cs_rina",
    });
    // A sole-occupant checkout on her own seat, on that same customer again.
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId,
        stripeAccountId: "acct_test",
        stripeSessionId: "cs_rina_seat",
        stripeCustomerId: "cus_rina",
        currency: "usd",
        amountPerDiverCents: 12000,
        totalCents: 12000,
        customerEmail: "rina@example.com",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_rina_seat",
      })
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (!checkout) throw new Error("fixture insert failed");
    await db
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: booking.id });
    const provider = providerReturning({ status: "deleted" });

    await anonymizeDiver(
      db,
      { shopId: shop.id, personId: diver.id, actorPersonId: owner.id },
      { customerProvider: provider },
    );

    // Four objects, four rows: two distinct sessions, one invoice, and one
    // customer no matter how many rows pointed at it. One delete, not three.
    expect(await obligationsFor(db, shop.id)).toEqual([
      "stripe_checkout_session_snapshot:cs_rina",
      "stripe_checkout_session_snapshot:cs_rina_seat",
      "stripe_customer:cus_rina",
      "stripe_invoice_snapshot:in_rina",
    ]);
    expect(provider.deleteCustomer).toHaveBeenCalledTimes(1);
  });

  it("clears the hosted page on a sole-occupant checkout the address sweep already blanked", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Solo Sofia", email: "sofia@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });
    const tripId = await seededTripId(db, shop.id);
    const [booking] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId, personId: diver.id })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("fixture insert failed");
    // The ordinary self-booked checkout: her own address on her own seat. The
    // address sweep matches it first and nulls `customer_email`, which is
    // exactly the row the sole-occupant sweep used to skip — leaving the
    // hosted page that renders her standing.
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId,
        stripeAccountId: "acct_test",
        stripeSessionId: "cs_sofia",
        stripeCustomerId: "cus_sofia",
        currency: "usd",
        amountPerDiverCents: 12000,
        totalCents: 12000,
        customerEmail: "sofia@example.com",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_sofia",
      })
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (!checkout) throw new Error("fixture insert failed");
    await db
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: booking.id });

    await anonymizeDiver(
      db,
      { shopId: shop.id, personId: diver.id, actorPersonId: owner.id },
      { customerProvider: providerReturning({ status: "deleted" }) },
    );

    const [erased] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    expect(erased?.customerEmail).toBeNull();
    expect(erased?.checkoutUrl).toBeNull();
    expect(await obligationsFor(db, shop.id)).toEqual([
      "stripe_checkout_session_snapshot:cs_sofia",
      "stripe_customer:cus_sofia",
    ]);
  });

  it("owes a sole-occupant checkout that carries no address at all", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Nameless Noor", email: "noor@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });
    const tripId = await seededTripId(db, shop.id);
    const [booking] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId, personId: diver.id })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("fixture insert failed");
    // `startBookingCheckout` takes a non-null address, so nothing writes this
    // row today. It is the shape the ledger has to survive the day the column
    // is nullable at write: the booking join is then the only handle on the
    // session, and a sweep that reads its handles out of `returning()` on an
    // address-filtered UPDATE hands back nothing.
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId,
        stripeAccountId: "acct_test",
        stripeSessionId: "cs_noor",
        stripeCustomerId: "cus_noor",
        currency: "usd",
        amountPerDiverCents: 12000,
        totalCents: 12000,
        customerEmail: null,
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_noor",
      })
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (!checkout) throw new Error("fixture insert failed");
    await db
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: booking.id });
    const provider = providerReturning({ status: "deleted" });

    await anonymizeDiver(
      db,
      { shopId: shop.id, personId: diver.id, actorPersonId: owner.id },
      { customerProvider: provider },
    );

    expect(await obligationsFor(db, shop.id)).toEqual([
      "stripe_checkout_session_snapshot:cs_noor",
      "stripe_customer:cus_noor",
    ]);
    expect(provider.deleteCustomer).toHaveBeenCalledWith(
      "acct_test",
      "cus_noor",
      expect.stringContaining(":customer-delete"),
    );
    const [erased] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    expect(erased?.checkoutUrl).toBeNull();
  });
});
