import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { addPartySeat, createBooking } from "@/db/bookings/bookings";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import { getBookingPayment } from "@/db/money/payments";
import { activityEvents, bookings, tripsWithDeleted } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { markPartyPaid, paymentMarkFactsForTrip, previewPartyPayment } from "./payment-marks";

vi.mock("@/db/bookings/seat-locks", async (original) => {
  const real = await original<typeof import("@/db/bookings/seat-locks")>();
  return { ...real, lockSeatRows: vi.fn(real.lockSeatRows) };
});

const ctx = fileScopedShopContext();

const FARE = 12_000;

/** A lead and two friends on a priced departure, every seat unpaid. `seatIds` are in the order a payment reaches them: Ada, then Milo. */
async function aPartyOfThree() {
  const { db, shop } = ctx;
  const all = await upcomingTripsWithCounts(db, shop.id);
  const trip = all.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  const other = all.find((t) => t.id !== trip?.id);
  if (!trip || !other) throw new Error("expected seeded trips missing");
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: FARE })
    .where(eq(tripsWithDeleted.id, trip.id));
  const lead = await createBooking(db, {
    actor: "public",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Nora Quinn",
    email: "nora-party-pay@example.com",
  });
  if (!lead.ok) throw new Error(`lead booking failed: ${lead.reason}`);
  const seat = async (seatName: string) => {
    const added = await addPartySeat(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      seatName,
    });
    if (!added.ok) throw new Error(`seat ${seatName} refused`);
    return added.bookingId;
  };
  const seats: [string, string] = [await seat("Ada Quinn"), await seat("Milo Quinn")];
  const [leadRow] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, lead.bookingId));
  const base = {
    shopId: shop.id,
    tripId: trip.id,
    leadBookingId: lead.bookingId,
    method: "cash" as const,
    // What the preview would have shown: the whole party owes three fares.
    expectedOwedCents: FARE * 3,
    currency: "usd" as const,
    recordedByPersonId: leadRow?.personId ?? "",
  };
  return { db, shop, trip, other, leadId: lead.bookingId, seatIds: seats, base };
}

async function held(seatId: string) {
  const payment = await getBookingPayment(ctx.db, ctx.shop.id, seatId);
  return payment ? { status: payment.status, amountCents: payment.amountCents } : null;
}

describe("markPartyPaid", () => {
  it("pays every seat its balance when the amount is exactly what the party owes", async () => {
    const { leadId, seatIds, base, db } = await aPartyOfThree();
    const result = await markPartyPaid(db, { ...base, amountCents: FARE * 3 });
    expect(result.kind).toBe("split");
    for (const id of [leadId, ...seatIds]) {
      expect(await held(id)).toEqual({ status: "paid", amountCents: FARE });
      const lines = await db
        .select({ by: activityEvents.actorPersonId })
        .from(activityEvents)
        .where(and(eq(activityEvents.bookingId, id), eq(activityEvents.code, "party_marked_paid")));
      expect(lines).toEqual([{ by: base.recordedByPersonId }]);
    }
  });

  it("leaves a deposit on the seat the money runs out on and the rest owing, writing nothing off", async () => {
    const { leadId, seatIds, base, db } = await aPartyOfThree();
    const result = await markPartyPaid(db, { ...base, amountCents: FARE + 5_000 });
    expect(result).toMatchObject({ kind: "split", unspentCents: FARE * 3 - FARE - 5_000 });
    expect(await held(leadId)).toEqual({ status: "paid", amountCents: FARE });
    expect(await held(seatIds[0])).toEqual({
      status: "deposit_paid",
      amountCents: 5_000,
    });
    expect(await held(seatIds[1])).toBeNull();
  });

  it("adds to a deposit already taken by hand instead of replacing it", async () => {
    const { seatIds, base, db, shop, leadId } = await aPartyOfThree();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatIds[0],
      status: "deposit_paid",
      currency: "usd" as const,
      amountCents: 3_000,
      method: "cash",
    });
    // The lead, then the deposit seat's remaining 9,000, then 1,000 on the last.
    await markPartyPaid(db, {
      ...base,
      expectedOwedCents: FARE * 3 - 3_000,
      amountCents: FARE + 9_000 + 1_000,
    });
    expect(await held(leadId)).toEqual({ status: "paid", amountCents: FARE });
    expect(await held(seatIds[0])).toEqual({ status: "paid", amountCents: FARE });
    expect(await held(seatIds[1])).toEqual({
      status: "deposit_paid",
      amountCents: 1_000,
    });
  });

  it("refuses more than the party owes and writes nothing", async () => {
    const { leadId, seatIds, base, db } = await aPartyOfThree();
    const result = await markPartyPaid(db, { ...base, amountCents: FARE * 3 + 1 });
    expect(result).toEqual({ kind: "over", owedCents: FARE * 3 });
    for (const id of [leadId, ...seatIds]) expect(await held(id)).toBeNull();
  });

  it("refuses the stale preview if a Stripe deposit changed the amount owed", async () => {
    const { leadId, seatIds, base, db, shop } = await aPartyOfThree();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatIds[1],
      status: "deposit_paid",
      currency: "usd" as const,
      amountCents: 2_000,
      provider: "stripe",
      providerRef: "pi_party",
    });
    const result = await markPartyPaid(db, { ...base, amountCents: FARE });
    expect(result.kind).toBe("changed");
    // Nothing landed on the seats that could have taken it, and the online
    // payment still points at its Stripe record.
    expect(await held(leadId)).toBeNull();
    expect((await getBookingPayment(db, shop.id, seatIds[1]))?.provider).toBe("stripe");
  });

  it("pays a Stripe deposit's remaining balance without replacing its captured pointer", async () => {
    const { leadId, seatIds, base, db, shop } = await aPartyOfThree();
    const seat = seatIds[1];
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seat,
      status: "deposit_paid",
      currency: "usd" as const,
      amountCents: 2_000,
      provider: "stripe",
      providerRef: "cs_party_mixed",
    });
    const online = async () =>
      (await paymentMarkFactsForTrip(db, shop.id, base.tripId)).get(seat)?.onlineHeldCents;
    expect(await online()).toBe(2_000);
    expect(
      (
        await markPartyPaid(db, {
          ...base,
          expectedOwedCents: FARE * 3 - 2_000,
          amountCents: FARE * 3 - 2_000,
        })
      ).kind,
    ).toBe("split");
    expect(await getBookingPayment(db, shop.id, seat)).toMatchObject({
      alsoByHand: true,
      providerRef: "cs_party_mixed",
      amountCents: FARE,
      handHeldCents: FARE - 2_000,
    });
    expect(await online()).toBe(2_000);
    expect(await held(leadId)).toEqual({ status: "paid", amountCents: FARE });
  });

  it("skips a seat already paid online in full rather than refusing", async () => {
    const { leadId, seatIds, base, db, shop } = await aPartyOfThree();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatIds[0],
      status: "paid",
      currency: "usd" as const,
      amountCents: FARE,
      provider: "stripe",
      providerRef: "pi_whole",
    });
    const result = await markPartyPaid(db, {
      ...base,
      expectedOwedCents: FARE * 2,
      amountCents: FARE * 2,
    });
    expect(result.kind).toBe("split");
    expect(await held(leadId)).toEqual({ status: "paid", amountCents: FARE });
    expect((await getBookingPayment(db, shop.id, seatIds[0]))?.provider).toBe("stripe");
    expect(await held(seatIds[1])).toEqual({ status: "paid", amountCents: FARE });
  });

  it("says so when no seat owes anything", async () => {
    const { base, db } = await aPartyOfThree();
    await markPartyPaid(db, { ...base, amountCents: FARE * 3 });
    expect(await markPartyPaid(db, { ...base, expectedOwedCents: 0, amountCents: 100 })).toEqual({
      kind: "nothing_owed",
    });
  });

  it("takes a payment once: a replay of the same confirm is refused and adds nothing (issue #2605)", async () => {
    const { leadId, seatIds, base, db } = await aPartyOfThree();
    const first = await markPartyPaid(db, { ...base, amountCents: 10_000 });
    expect(first.kind).toBe("split");
    const replay = await markPartyPaid(db, { ...base, amountCents: 10_000 });
    expect(replay).toEqual({ kind: "changed" });
    expect(await held(leadId)).toEqual({ status: "deposit_paid", amountCents: 10_000 });
    for (const id of seatIds) expect(await held(id)).toBeNull();
  });

  it("refuses a confirm whose preview named a different owed total, and writes nothing", async () => {
    const { leadId, seatIds, base, db } = await aPartyOfThree();
    const result = await markPartyPaid(db, {
      ...base,
      expectedOwedCents: FARE * 3 + 1,
      amountCents: FARE,
    });
    expect(result).toEqual({ kind: "changed" });
    for (const id of [leadId, ...seatIds]) expect(await held(id)).toBeNull();
  });

  it("does not pay a cancelled seat", async () => {
    const { base, db, seatIds, shop } = await aPartyOfThree();
    const { cancelBooking } = await import("@/db/bookings/bookings");
    await cancelBooking(db, shop.id, seatIds[1]);
    const result = await markPartyPaid(db, { ...base, amountCents: FARE * 3 });
    expect(result).toEqual({ kind: "over", owedCents: FARE * 2 });
  });

  it("finds no party for a lead in another shop or on another departure", async () => {
    const { base, db, other } = await aPartyOfThree();
    const otherShop = "00000000-0000-4000-8000-000000000000";
    expect(await markPartyPaid(db, { ...base, shopId: otherShop, amountCents: FARE })).toEqual({
      kind: "not_found",
    });
    expect(await markPartyPaid(db, { ...base, tripId: other.id, amountCents: FARE })).toEqual({
      kind: "not_found",
    });
  });

  it("previews the same split without writing it", async () => {
    const { leadId, seatIds, base, db } = await aPartyOfThree();
    const preview = await previewPartyPayment(db, { ...base, amountCents: FARE + 5_000 });
    expect(preview).toMatchObject({
      kind: "split",
      unspentCents: FARE * 3 - FARE - 5_000,
      shares: [
        { bookingId: leadId, personName: "Nora Quinn", amountCents: FARE, settles: true },
        { bookingId: seatIds[0], personName: "Ada Quinn", amountCents: 5_000, settles: false },
      ],
    });
    for (const id of [leadId, ...seatIds]) expect(await held(id)).toBeNull();
  });
});

describe("the party read and its lock", () => {
  const partyLocks = () =>
    vi.mocked(lockSeatRows).mock.calls.filter(([, options]) => options?.of === bookings).length;

  it("previews without locking a seat", async () => {
    const { db, base } = await aPartyOfThree();
    vi.mocked(lockSeatRows).mockClear();
    await previewPartyPayment(db, { ...base, amountCents: FARE * 3 });
    expect(partyLocks()).toBe(0);
  });

  it("locks the party's seats before it writes", async () => {
    const { db, base } = await aPartyOfThree();
    vi.mocked(lockSeatRows).mockClear();
    await markPartyPaid(db, { ...base, amountCents: FARE * 3 });
    expect(partyLocks()).toBe(1);
  });
});

describe("paymentMarkFactsForTrip", () => {
  it("says a deposit was taken with no amount, and owes no figure for it", async () => {
    const { db, shop, trip, leadId, seatIds } = await aPartyOfThree();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: leadId,
      status: "deposit_paid",
      currency: "usd" as const,
      amountCents: null,
      method: "cash",
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatIds[0],
      status: "deposit_paid",
      currency: "usd" as const,
      amountCents: 3_000,
      method: "cash",
    });
    const facts = await paymentMarkFactsForTrip(db, shop.id, trip.id);
    expect(facts.get(leadId)).toMatchObject({ depositUnrecorded: true, balanceOwedCents: null });
    expect(facts.get(seatIds[0])).toMatchObject({
      depositUnrecorded: false,
      balanceOwedCents: FARE - 3_000,
    });
    expect(facts.get(seatIds[1])).toMatchObject({
      depositUnrecorded: false,
      balanceOwedCents: FARE,
    });
  });
});
