// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBookingParty } from "@/db/bookings/bookings";
import {
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  peopleWithRemoved,
} from "@/db/schema/index";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail } from "@/test/fakes";
import { type ReportedSettlement, sendPartyPaymentReceipt } from "./party-payment-receipt";

/**
 * **The lead hears the group total once Stripe says it is paid**. The
 * confirmation goes out before the payment exists, so this is the one message
 * that names what Stripe settled. The webhook sends it only on the delivery
 * that completes the checkout (`firstCompletion`), so these tests drive the
 * same gate the route does.
 */
const ctx = fileScopedShopContext();

async function group(names: string[]) {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  await editTrip(db, shop.id, reef.id, {
    title: reef.title,
    startsAt: reef.startsAt,
    endsAt: reef.endsAt,
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: 18_000,
  });
  const party = await createBookingParty(
    db,
    names.map((fullName, index) => ({
      actor: "staff" as const,
      shopId: shop.id,
      tripId: reef.id,
      fullName,
      email: `${fullName.split(" ")[0]?.toLowerCase()}${index}@example.com`,
    })),
  );
  if (!party.ok) throw new Error(`party booking failed: ${party.reason}`);
  const bookingIds = party.bookings.map((b) => b.bookingId);
  const started = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: reef.id,
      bookingIds,
      customerEmail: "lead@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    fakeCheckout(),
  );
  if (!started.ok) throw new Error(`checkout refused: ${started.reason}`);
  return { db, shop, bookingIds, checkout: started.checkout };
}

/** What the webhook does on a paid event: settle, then the receipt on the first completion only. */
async function deliverPaid(
  g: Awaited<ReturnType<typeof group>>,
  email: ReturnType<typeof fakeEmail>,
  settledCents: number | null = 31_590,
  reported: Partial<ReportedSettlement> = {},
) {
  const outcome: { firstCompletion: boolean; reportedOverCeiling?: boolean } = {
    firstCompletion: false,
  };
  const checkout = await markCheckoutPaidBySessionId(g.db, {
    stripeSessionId: g.checkout.stripeSessionId,
    settledTotalCents: settledCents,
    outcome,
  });
  if (checkout && outcome.firstCompletion) {
    return {
      first: true,
      result: await sendPartyPaymentReceipt(
        g.db,
        checkout,
        {
          currency: g.checkout.currency,
          overCeiling: outcome.reportedOverCeiling ?? false,
          ...reported,
        },
        { provider: email.provider },
      ),
    };
  }
  return { first: false, result: null };
}

describe("markCheckoutPaidBySessionId firstCompletion", () => {
  it("is true on the completing call only, never on a replay", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const email = fakeEmail();
    expect((await deliverPaid(g, email)).first).toBe(true);
    expect((await deliverPaid(g, email)).first).toBe(false);
    expect((await deliverPaid(g, email)).first).toBe(false);
  });

  it("is false for a checkout already expired locally (paid after close)", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    await markCheckoutExpiredBySessionId(g.db, g.checkout.stripeSessionId);
    expect((await deliverPaid(g, fakeEmail())).first).toBe(false);
  });
});

describe("sendPartyPaymentReceipt", () => {
  it("tells the lead what Stripe settled for the whole group, and only once however often Stripe says so", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const email = fakeEmail();
    expect((await deliverPaid(g, email)).result).toBe("sent");
    await deliverPaid(g, email);
    await deliverPaid(g, email);
    expect(email.sent).toHaveLength(1);
    const [sent] = email.sent;
    if (sent?.kind !== "party_payment_receipt") throw new Error("wrong kind");
    expect(sent).toMatchObject({
      to: "pat0@example.com",
      checkoutId: g.checkout.id,
      seats: 2,
      // Stripe's settled figure, not the 36,000 that was asked.
      amountCents: 31_590,
      currency: g.checkout.currency,
    });
  });

  it("sends nothing when Stripe reported no settled total", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const email = fakeEmail();
    expect((await deliverPaid(g, email, null)).result).toBe("no_settled_total");
    expect(email.sent).toHaveLength(0);
  });

  it("sends nothing when Stripe reported more than could have been asked, which the record clamps", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const email = fakeEmail();
    // The asked total is 36,000 with no tax: 90,000 is not a figure to read back.
    expect((await deliverPaid(g, email, 90_000)).result).toBe("not_trusted");
    expect(email.sent).toHaveLength(0);
  });

  it("sends nothing when the session's currency is not the checkout's, or is absent", async () => {
    const mismatch = await group(["Pat Party", "Sam Second"]);
    const first = fakeEmail();
    expect((await deliverPaid(mismatch, first, 31_590, { currency: "eur" })).result).toBe(
      "not_trusted",
    );
    expect(first.sent).toHaveLength(0);
  });

  it("sends nothing when the session names no currency at all", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const email = fakeEmail();
    expect((await deliverPaid(g, email, 31_590, { currency: null })).result).toBe("not_trusted");
    expect(email.sent).toHaveLength(0);
  });

  it("sends nothing when the lead's latest checkout is a different one than the one completing", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const email = fakeEmail();
    const checkout = await markCheckoutPaidBySessionId(g.db, {
      stripeSessionId: g.checkout.stripeSessionId,
      settledTotalCents: 31_590,
    });
    if (!checkout) throw new Error("expected the checkout");
    // A newer, completed attempt over the same seats: the lead's latest.
    const { id: _id, ...rest } = checkout;
    const [newer] = await g.db
      .insert(checkoutsOfEitherPurpose)
      .values({
        ...rest,
        stripeSessionId: "cs_newer_attempt",
        createdAt: new Date(checkout.createdAt.getTime() + 60_000),
      })
      .returning();
    if (!newer) throw new Error("expected a newer checkout");
    const seats = await g.db
      .select()
      .from(checkoutBookingsOfEitherPurpose)
      .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id));
    await g.db
      .insert(checkoutBookingsOfEitherPurpose)
      .values(seats.map(({ id: _seat, ...seat }) => ({ ...seat, checkoutId: newer.id })));
    expect(
      await sendPartyPaymentReceipt(
        g.db,
        checkout,
        { currency: checkout.currency, overCeiling: false },
        { provider: email.provider },
      ),
    ).toBe("not_trusted");
    expect(email.sent).toHaveLength(0);
  });

  it("sends nothing for a single seat, which already gets Stripe's own receipt", async () => {
    const g = await group(["Solo Diver"]);
    const email = fakeEmail();
    expect((await deliverPaid(g, email, 17_000)).result).toBe("not_a_group");
    expect(email.sent).toHaveLength(0);
  });

  it("sends nothing when the covered seats do not name exactly one real lead", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const second = g.bookingIds[1];
    if (!second) throw new Error("no second seat");
    // Two seats that each claim to lead: no single lead to tell.
    await g.db.update(bookings).set({ partyLeadBookingId: null }).where(eq(bookings.id, second));
    const email = fakeEmail();
    expect((await deliverPaid(g, email)).result).toBe("not_a_group");
    expect(email.sent).toHaveLength(0);
  });

  it("sends nothing when the lead cancelled before the money landed", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const lead = g.bookingIds[0];
    if (!lead) throw new Error("no lead");
    await cancelBooking(g.db, g.shop.id, lead);
    const email = fakeEmail();
    await deliverPaid(g, email);
    expect(email.sent).toHaveLength(0);
  });

  it("sends nothing to a lead with no address", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    await g.db
      .update(peopleWithRemoved)
      .set({ email: null })
      .where(eq(peopleWithRemoved.fullName, "Pat Party"));
    const email = fakeEmail();
    expect((await deliverPaid(g, email)).result).toBe("no_address");
    expect(email.sent).toHaveLength(0);
  });

  it("sends a lead who booked from a shared inbox the receipt there", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    await g.db
      .update(peopleWithRemoved)
      .set({ email: null })
      .where(eq(peopleWithRemoved.fullName, "Pat Party"));
    const [lead] = g.bookingIds;
    await g.db
      .update(bookings)
      .set({ deliveryEmail: "home@example.com" })
      .where(eq(bookings.id, lead ?? ""));
    const email = fakeEmail();
    expect((await deliverPaid(g, email)).result).toBe("sent");
    expect(email.sent.map((sent) => ("to" in sent ? sent.to : null))).toEqual(["home@example.com"]);
  });

  it("never throws at the webhook when the provider does", async () => {
    const g = await group(["Pat Party", "Sam Second"]);
    const email = fakeEmail(undefined, {
      async send() {
        throw new Error("ses down");
      },
    });
    const { result } = await deliverPaid(g, email);
    expect(result).toBe("not_sent");
  });
});
