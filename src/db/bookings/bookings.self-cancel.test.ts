import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import type { AppDb } from "@/db/client";
import { bookingCapabilities, bookings } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import * as bookingCapabilitiesModule from "./booking-capabilities";
import * as bookingCapabilityLifecycleModule from "./booking-capability-lifecycle";
import { cancelBooking, createBookingParty, selfCancelBooking } from "./bookings";
import { bookVisitor, seededContextFor } from "./bookings.test-support";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

describe("selfCancelBooking (diver self-service, docs ADR 20260821-the-diver-may-release-their-own-seat)", () => {
  it("cancels a plain booked seat", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");

    expect(await selfCancelBooking(db, { shopId: shop.id, bookingId: booked.bookingId })).toEqual({
      ok: true,
    });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("cancelled");
  });

  it("refuses a booking that's already canceled", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);

    expect(await selfCancelBooking(db, { shopId: shop.id, bookingId: booked.bookingId })).toEqual({
      ok: false,
      reason: "already_cancelled",
    });
  });

  it("refuses a day-of state a diver should never flip back through a pre-trip link", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await markArrived(db, booked.bookingId);

    expect(await selfCancelBooking(db, { shopId: shop.id, bookingId: booked.bookingId })).toEqual({
      ok: false,
      reason: "not_cancellable",
    });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("booked");
    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: open.id,
        bookingId: booked.bookingId,
      }),
    ).toBe("arrived");
  });

  it("refuses to cancel a seat on a trip that's already departed", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");

    const result = await selfCancelBooking(db, {
      shopId: shop.id,
      bookingId: booked.bookingId,
      now: new Date(open.startsAt.getTime() + 60 * 60 * 1000), // an hour after departure
    });
    expect(result).toEqual({ ok: false, reason: "trip_departed" });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("booked");
  });

  it("scopes to the shop and reports an unknown booking as not found", async () => {
    const { db, shop } = await seededContext();
    expect(
      await selfCancelBooking(db, {
        shopId: shop.id,
        bookingId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("selfCancelBooking with the party (batch 6 item 10)", () => {
  async function bookParty() {
    const { db, shop, open } = await seededContext();
    const outcome = await createBookingParty(
      db,
      ["Lena Ortiz", "Milo Ortiz", "Pia Ortiz", "Tom Ortiz"].map((fullName, index) => ({
        actor: "public" as const,
        shopId: shop.id,
        tripId: open.id,
        fullName,
        ...(index === 0 ? { email: "lena-ortiz@example.com" } : {}),
      })),
    );
    if (!outcome.ok) throw new Error("setup party failed");
    const [lead, milo, pia, tom] = outcome.bookings.map((seat) => seat.bookingId);
    if (!lead || !milo || !pia || !tom) throw new Error("setup party failed");
    return { db, shop, open, lead, milo, pia, tom };
  }

  async function statusOf(db: AppDb, bookingId: string) {
    const [row] = await db
      .select({ status: bookings.status })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    return row?.status;
  }

  it("cancels the lead's unclaimed seats with the lead, and keeps a claimed or checked-in one", async () => {
    const { db, shop, open, lead, milo, pia, tom } = await bookParty();
    await db.update(bookings).set({ claimedAt: nowDate() }).where(eq(bookings.id, pia));
    await markArrived(db, tom);

    const result = await selfCancelBooking(db, {
      shopId: shop.id,
      bookingId: lead,
      withUnclaimedParty: true,
    });

    expect(result).toEqual({
      ok: true,
      party: {
        cancelled: [{ bookingId: milo, seatName: "Milo Ortiz", ownAddress: false }],
        stayed: expect.arrayContaining([
          { bookingId: pia, seatName: "Pia Ortiz" },
          { bookingId: tom, seatName: "Tom Ortiz" },
        ]),
      },
    });
    expect(await statusOf(db, lead)).toBe("cancelled");
    expect(await statusOf(db, milo)).toBe("cancelled");
    expect(await statusOf(db, pia)).toBe("booked");
    expect(await statusOf(db, tom)).toBe("booked");
    expect(
      await standingArrivalStatus(db, { shopId: shop.id, tripId: open.id, bookingId: tom }),
    ).toBe("arrived");
  });

  it("marks a released seat with its own address apart from one on the lead's (batch 6 layer 2 review)", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Lena Ortiz",
        email: "lena-ortiz@example.com",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Milo Ortiz",
        email: "milo-ortiz@example.com",
      },
      { actor: "public", shopId: shop.id, tripId: open.id, fullName: "Pia Ortiz" },
      { actor: "public", shopId: shop.id, tripId: open.id, fullName: "Tom Ortiz" },
    ]);
    if (!outcome.ok) throw new Error(`setup party failed: ${outcome.reason}`);
    const [lead, milo, pia, tom] = outcome.bookings.map((seat) => seat.bookingId);
    // An address is unique within a shop (people_shop_email_unique), so a seat
    // on the lead's address is a seat with no address of its own: Pia and Tom.
    const result = await selfCancelBooking(db, {
      shopId: shop.id,
      bookingId: lead ?? "",
      withUnclaimedParty: true,
    });

    if (!result.ok) throw new Error("cancel refused");
    const own = new Map(result.party?.cancelled.map((seat) => [seat.bookingId, seat.ownAddress]));
    expect(own.get(milo ?? "")).toBe(true);
    expect(own.get(pia ?? "")).toBe(false);
    expect(own.get(tom ?? "")).toBe(false);
  });

  it("reaches no other seat when a member cancels their own", async () => {
    const { db, shop, lead, milo, pia } = await bookParty();
    const result = await selfCancelBooking(db, {
      shopId: shop.id,
      bookingId: milo,
      withUnclaimedParty: true,
    });
    expect(result).toEqual({ ok: true });
    expect(await statusOf(db, lead)).toBe("booked");
    expect(await statusOf(db, pia)).toBe("booked");
  });

  it("leaves the party alone unless the caller asks", async () => {
    const { db, shop, lead, milo } = await bookParty();
    expect(await selfCancelBooking(db, { shopId: shop.id, bookingId: lead })).toEqual({ ok: true });
    expect(await statusOf(db, milo)).toBe("booked");
  });

  it("cancels nothing in the party when the lead's own seat is refused", async () => {
    const { db, shop, open, lead, milo } = await bookParty();
    const result = await selfCancelBooking(db, {
      shopId: shop.id,
      bookingId: lead,
      withUnclaimedParty: true,
      now: new Date(open.startsAt.getTime() + 60 * 60 * 1000),
    });
    expect(result).toEqual({ ok: false, reason: "trip_departed" });
    expect(await statusOf(db, milo)).toBe("booked");
  });
});

describe("cancelBooking (staff cancellation runs status update + capability revoke atomically)", () => {
  it("cancels the booking and revokes its outstanding capabilities together", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    const issued = await bookingCapabilitiesModule.issueBookingCapability(db, {
      shopId: shop.id,
      bookingId: booked.bookingId,
      purpose: "readiness",
    });
    if (!issued) throw new Error("setup capability failed");

    await cancelBooking(db, shop.id, booked.bookingId);

    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("cancelled");
    const [capability] = await db
      .select()
      .from(bookingCapabilities)
      .where(eq(bookingCapabilities.bookingId, booked.bookingId));
    expect(capability?.revokedAt).not.toBeNull();
  });

  it("rolls the booking status back to booked when the capability revoke fails, instead of leaving it canceled with live capabilities", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    const issued = await bookingCapabilitiesModule.issueBookingCapability(db, {
      shopId: shop.id,
      bookingId: booked.bookingId,
      purpose: "readiness",
    });
    if (!issued) throw new Error("setup capability failed");

    const revokeSpy = vi
      .spyOn(bookingCapabilityLifecycleModule, "revokeBookingCapabilities")
      .mockRejectedValueOnce(new Error("simulated revoke failure"));
    try {
      await expect(cancelBooking(db, shop.id, booked.bookingId)).rejects.toThrow(
        "simulated revoke failure",
      );
    } finally {
      revokeSpy.mockRestore();
    }

    // The failed revoke must have rolled the status write back too — an
    // atomic cancelBooking never leaves the booking cancelled while its
    // capabilities are still live.
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("booked");
    const [capability] = await db
      .select()
      .from(bookingCapabilities)
      .where(eq(bookingCapabilities.bookingId, booked.bookingId));
    expect(capability?.revokedAt).toBeNull();
  });
});
