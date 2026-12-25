import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { paymentEntries } from "@/db/money/payments";
import { bookingPaymentEvents, peopleWithRemoved } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { connectStripe } from "@/test/shop-facts/take-payments";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { getDiverRecord, loadDiverGear } from "./diver-record";

const ctx = fileScopedShopContext();

describe("loadDiverGear", () => {
  it("offers the rent door only when the shop has a fleet and the record is live", async () => {
    const { db, shop } = ctx;
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!person) throw new Error("seeded person missing");

    const live = await loadDiverGear(db, shop, person.id, { removed: false });
    expect(live.hasFleet).toBe(true);
    expect(Array.isArray(live.ownPieces)).toBe(true);
    expect(Array.isArray(live.workOrders)).toBe(true);
    expect(Array.isArray(live.counterRentals)).toBe(true);

    const removed = await loadDiverGear(db, shop, person.id, { removed: true });
    expect(removed.hasFleet).toBe(false);
  });
});

describe("getDiverRecord", () => {
  it("offers Collect on an unpaid seat only to a reader who can raise the invoice", async () => {
    const { db, shop } = ctx;
    const diver = await insertPerson(db, shop.id);
    const trip = await insertTrip(db, shop.id);
    const seat = { shopId: shop.id, tripId: trip.id, personId: diver.id };
    const booking = await insertBooking(db, seat);
    await db.insert(bookingPaymentEvents).values(
      paymentEntries({
        shopId: shop.id,
        currency: "usd",
        bookingId: booking.id,
        status: "unpaid",
        amountCents: 13_000,
      }),
    );
    await connectStripe(db, shop);
    const recordFor = async (email: string) => {
      const record = await getDiverRecord(db, shop, diver.id, {
        viewerPersonId: await seededStaffPersonId(db, shop.id, email),
        activityPage: 1,
        bookingPage: 1,
        now: nowDate(),
      });
      if (record?.kind !== "record") throw new Error("expected a record");
      return {
        somewhere: record.collectHasSomewhereToGo,
        acts: record.status
          .filter((row) => row.kind === "payment")
          .map((row) => row.action?.target),
      };
    };

    expect(await recordFor(SEEDED_OWNER_EMAIL)).toEqual({ somewhere: true, acts: ["collect"] });
    expect(await recordFor(SEEDED_CAPTAIN_EMAIL)).toEqual({ somewhere: false, acts: [undefined] });
  });
});
