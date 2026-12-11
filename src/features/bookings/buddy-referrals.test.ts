// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookingReferrals, bookings, peopleWithRemoved, shops } from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  buddyReferredSeatsForWindow,
  buddyReferrersForWindow,
  friendsBroughtBy,
  recordBuddyReferral,
  resolveBuddyReferral,
} from "./buddy-referrals";
import { buddyReferralId } from "./buddy-tokens";

/**
 * **The buddy seat, at the database** (ADR 20260908-one-hand, decision 6,
 * lever W).
 *
 * Two rules, and both are about what happens when the id is *wrong*: junk is
 * ignored so a mangled paste still books a seat, and another shop's booking is
 * ignored so a diver carrying one shop's link cannot hand a second shop a
 * number about the first.
 */
async function context() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("expected seeded trip missing");
  return { db, shop, open };
}

async function book(db: AppDb, shopId: string, tripId: string, who: string) {
  const outcome = await createBooking(db, {
    actor: "public",
    shopId,
    tripId,
    fullName: who,
    email: `${who.toLowerCase().replaceAll(" ", ".")}@example.com`,
  });
  if (!outcome.ok) throw new Error(`booking failed: ${outcome.reason}`);
  return outcome;
}

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("resolveBuddyReferral", () => {
  it("resolves a signed id to the booking whose recap carried it", async () => {
    const { db, shop, open } = await context();
    const ravi = await book(db, shop.id, open.id, "Ravi Nair");
    const amira = await book(db, shop.id, open.id, "Amira Khan");

    expect(
      await resolveBuddyReferral(db, {
        shopId: shop.id,
        referralId: buddyReferralId(ravi.bookingId),
        bookingId: amira.bookingId,
      }),
    ).toBe(ravi.bookingId);
  });

  it("ignores junk rather than refusing the seat", async () => {
    const { db, shop, open } = await context();
    const amira = await book(db, shop.id, open.id, "Amira Khan");
    for (const referralId of [null, "", "hello", "../etc/passwd", "a".repeat(400)]) {
      expect(
        await resolveBuddyReferral(db, {
          shopId: shop.id,
          referralId,
          bookingId: amira.bookingId,
        }),
      ).toBeNull();
    }
  });

  it("ignores a bare booking id, however real", async () => {
    const { db, shop, open } = await context();
    const ravi = await book(db, shop.id, open.id, "Ravi Nair");
    const amira = await book(db, shop.id, open.id, "Amira Khan");
    expect(
      await resolveBuddyReferral(db, {
        shopId: shop.id,
        referralId: ravi.bookingId,
        bookingId: amira.bookingId,
      }),
    ).toBeNull();
  });

  it("ignores a booking that belongs to another shop", async () => {
    const { db, shop, open } = await context();
    const ravi = await book(db, shop.id, open.id, "Ravi Nair");
    const amira = await book(db, shop.id, open.id, "Amira Khan");
    expect(
      await resolveBuddyReferral(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        referralId: buddyReferralId(ravi.bookingId),
        bookingId: amira.bookingId,
      }),
    ).toBeNull();
  });

  /**
   * **A diver's own link is not a buddy seat** (security review of this slice,
   * finding 6). A diver reads their own recap, taps their own "bring a buddy"
   * link because it is the fastest way back to the schedule, and books their
   * next seat — and the shop was told a friend arrived. The people are
   * compared, not just the bookings.
   */
  it("ignores a diver arriving on their own link, on a different seat", async () => {
    const { db, shop, open } = await context();
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const other = trips.find((trip) => trip.id !== open.id && trip.booked < trip.capacity);
    if (!other) throw new Error("expected a second open trip");

    const first = await book(db, shop.id, open.id, "Ravi Nair");
    // The same diver — resolved by the same email — on the next departure.
    const second = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: other.id,
      fullName: "Ravi Nair",
      email: "ravi.nair@example.com",
    });
    if (!second.ok) throw new Error(`second booking failed: ${second.reason}`);
    expect(second.personId).toBe(first.personId);

    expect(
      await resolveBuddyReferral(db, {
        shopId: shop.id,
        referralId: buddyReferralId(first.bookingId),
        bookingId: second.bookingId,
      }),
    ).toBeNull();
  });

  it("ignores a seat crediting itself", async () => {
    const { db, shop, open } = await context();
    const amira = await book(db, shop.id, open.id, "Amira Khan");
    expect(
      await resolveBuddyReferral(db, {
        shopId: shop.id,
        referralId: buddyReferralId(amira.bookingId),
        bookingId: amira.bookingId,
      }),
    ).toBeNull();
  });
});

describe("recordBuddyReferral", () => {
  it("records one row per seat, and a retry converges on the first link", async () => {
    const { db, shop, open } = await context();
    const ravi = await book(db, shop.id, open.id, "Ravi Nair");
    const keiko = await book(db, shop.id, open.id, "Keiko Tan");
    const amira = await book(db, shop.id, open.id, "Amira Khan");

    await recordBuddyReferral(db, {
      shopId: shop.id,
      bookingId: amira.bookingId,
      referredByBookingId: ravi.bookingId,
    });
    await recordBuddyReferral(db, {
      shopId: shop.id,
      bookingId: amira.bookingId,
      referredByBookingId: keiko.bookingId,
    });

    const rows = await db
      .select()
      .from(bookingReferrals)
      .where(eq(bookingReferrals.bookingId, amira.bookingId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.referredByBookingId).toBe(ravi.bookingId);
  });
});

describe("buddyReferredSeatsForWindow", () => {
  it("counts seats on this window's departures, for this shop only", async () => {
    const { db, shop, open } = await context();
    const ravi = await book(db, shop.id, open.id, "Ravi Nair");
    const amira = await book(db, shop.id, open.id, "Amira Khan");
    await recordBuddyReferral(db, {
      shopId: shop.id,
      bookingId: amira.bookingId,
      referredByBookingId: ravi.bookingId,
    });

    const from = new Date(open.startsAt.getTime() - 24 * 60 * 60 * 1000);
    const to = new Date(open.startsAt.getTime() + 24 * 60 * 60 * 1000);
    expect(await buddyReferredSeatsForWindow(db, shop.id, from, to)).toBe(1);
    expect(
      await buddyReferredSeatsForWindow(db, "00000000-0000-4000-8000-000000000000", from, to),
    ).toBe(0);

    const before = new Date(open.startsAt.getTime() - 400 * 24 * 60 * 60 * 1000);
    const beforeEnd = new Date(open.startsAt.getTime() - 300 * 24 * 60 * 60 * 1000);
    expect(await buddyReferredSeatsForWindow(db, shop.id, before, beforeEnd)).toBe(0);
  });
});

/**
 * **Who brings their friends**: the
 * referring diver is the shop's own, so staff may see them named. People are
 * counted, not seats, and a seat that left the boat counts nothing.
 */
describe("the divers who bring friends", () => {
  async function personOf(db: AppDb, bookingId: string) {
    const [row] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    if (!row) throw new Error("seat missing");
    return row.personId;
  }

  it("names each referrer with the distinct friends they brought, most first", async () => {
    const { db, shop, open } = await context();
    const priya = await book(db, shop.id, open.id, "Priya Sharma");
    const bjorn = await book(db, shop.id, open.id, "Bjorn Aasen");
    for (const [friend, by] of [
      ["Ines Costa", priya],
      ["Diego Alvarez", priya],
      ["Omar Haddad", bjorn],
    ] as const) {
      const seat = await book(db, shop.id, open.id, friend);
      await recordBuddyReferral(db, {
        shopId: shop.id,
        bookingId: seat.bookingId,
        referredByBookingId: by.bookingId,
      });
    }
    const window = [
      new Date(open.startsAt.getTime() - 1),
      new Date(open.startsAt.getTime() + 1),
    ] as const;

    expect(await buddyReferrersForWindow(db, shop.id, ...window)).toEqual([
      { personId: await personOf(db, priya.bookingId), fullName: "Priya Sharma", friends: 2 },
      { personId: await personOf(db, bjorn.bookingId), fullName: "Bjorn Aasen", friends: 1 },
    ]);
    expect(await friendsBroughtBy(db, shop.id, await personOf(db, priya.bookingId))).toBe(2);
  });

  it("counts the same friend on two departures once and excludes a self-referral", async () => {
    const { db, shop, open } = await context();
    const priya = await book(db, shop.id, open.id, "Priya Sharma");
    const friend = await book(db, shop.id, open.id, "Ines Costa");
    const later = await createTrip(db, {
      shopId: shop.id,
      title: "Another buddy departure",
      startsAt: new Date(open.startsAt.getTime() + 24 * 60 * 60 * 1000),
      endsAt: new Date(open.startsAt.getTime() + 27 * 60 * 60 * 1000),
      capacity: 6,
    });
    if (!later) throw new Error("later departure refused");
    const returningFriend = await book(db, shop.id, later.id, "Ines Costa");
    const self = await book(db, shop.id, later.id, "Priya Sharma");
    for (const seat of [friend, returningFriend, self]) {
      await recordBuddyReferral(db, {
        shopId: shop.id,
        bookingId: seat.bookingId,
        referredByBookingId: priya.bookingId,
      });
    }
    expect(
      await buddyReferrersForWindow(
        db,
        shop.id,
        new Date(open.startsAt.getTime() - 1),
        new Date(later.startsAt.getTime() + 1),
      ),
    ).toEqual([
      { personId: await personOf(db, priya.bookingId), fullName: "Priya Sharma", friends: 1 },
    ]);
  });

  it("counts nothing for a friend's canceled seat, and leaves out an erased referrer", async () => {
    const { db, shop, open } = await context();
    const priya = await book(db, shop.id, open.id, "Priya Sharma");
    const friend = await book(db, shop.id, open.id, "Ines Costa");
    await recordBuddyReferral(db, {
      shopId: shop.id,
      bookingId: friend.bookingId,
      referredByBookingId: priya.bookingId,
    });
    const window = [
      new Date(open.startsAt.getTime() - 1),
      new Date(open.startsAt.getTime() + 1),
    ] as const;
    const priyaId = await personOf(db, priya.bookingId);

    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, priyaId));
    expect(await buddyReferrersForWindow(db, shop.id, ...window)).toEqual([]);

    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, friend.bookingId));
    expect(await friendsBroughtBy(db, shop.id, priyaId)).toBe(0);
  });

  it("names no referrer whose seat is another shop's, even from a row that says otherwise (security review r5-4, N4)", async () => {
    const { db, shop, open } = await context();
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Reef Co", slug: "other-reef-co-referrals", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!other) throw new Error("shop not created");
    const elsewhere = await createTrip(db, {
      shopId: other.id,
      title: "Elsewhere",
      startsAt: open.startsAt,
      endsAt: new Date(open.startsAt.getTime() + 3 * 60 * 60 * 1000),
      capacity: 6,
      plannedDives: 1,
    });
    if (!elsewhere) throw new Error("trip not created");
    const outsider = await book(db, other.id, elsewhere.id, "Outside Referrer");
    const friend = await book(db, shop.id, open.id, "Ines Costa");
    // The write side refuses this (`resolveBuddyReferral` is shop-scoped);
    // the row is planted to prove the read does not lean on that alone.
    await db.insert(bookingReferrals).values({
      shopId: shop.id,
      bookingId: friend.bookingId,
      referredByBookingId: outsider.bookingId,
    });
    const window = [
      new Date(open.startsAt.getTime() - 1),
      new Date(open.startsAt.getTime() + 1),
    ] as const;

    expect(await buddyReferrersForWindow(db, shop.id, ...window)).toEqual([]);
    expect(await friendsBroughtBy(db, shop.id, await personOf(db, outsider.bookingId))).toBe(0);
  });
});

/**
 * **"Bring a buddy" switched off** (ADR 20261005-optional-shop-features): an
 * old link still books a seat but credits nobody, and the counts read as none
 * while every recorded referral is kept for when it is switched back on.
 */
describe("a shop with Bring a buddy switched off", () => {
  it("credits no new referral, counts none, and keeps the ones it has", async () => {
    const { db, shop, open } = await context();
    const ravi = await book(db, shop.id, open.id, "Ravi Nair");
    const amira = await book(db, shop.id, open.id, "Amira Khan");
    const noor = await book(db, shop.id, open.id, "Noor Saleh");
    await recordBuddyReferral(db, {
      shopId: shop.id,
      bookingId: amira.bookingId,
      referredByBookingId: ravi.bookingId,
    });
    await db.update(shops).set({ buddyLinksEnabled: false }).where(eq(shops.id, shop.id));

    expect(
      await resolveBuddyReferral(db, {
        shopId: shop.id,
        referralId: buddyReferralId(ravi.bookingId),
        bookingId: noor.bookingId,
      }),
    ).toBeNull();
    const window = [
      new Date(open.startsAt.getTime() - 1),
      new Date(open.startsAt.getTime() + 1),
    ] as const;
    const [raviRow] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, ravi.bookingId));
    expect(await buddyReferredSeatsForWindow(db, shop.id, ...window)).toBe(0);
    expect(await buddyReferrersForWindow(db, shop.id, ...window)).toEqual([]);
    expect(await friendsBroughtBy(db, shop.id, raviRow?.personId ?? "")).toBe(0);

    const kept = await db
      .select()
      .from(bookingReferrals)
      .where(eq(bookingReferrals.bookingId, amira.bookingId));
    expect(kept).toHaveLength(1);

    await db.update(shops).set({ buddyLinksEnabled: true }).where(eq(shops.id, shop.id));
    expect(await buddyReferredSeatsForWindow(db, shop.id, ...window)).toBe(1);
  });
});
