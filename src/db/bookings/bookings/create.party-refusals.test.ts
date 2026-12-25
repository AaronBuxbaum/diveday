import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertTrip } from "@/test/rows";
import { createBookingParty } from "./create";
import type { BookingRequest } from "./types";

const ctx = fileScopedShopContext();
const HOUR = 3_600_000;

async function departure() {
  const trip = await insertTrip(ctx.db, ctx.shop.id, { capacity: 6 });
  const seat = (fullName: string, actor: BookingRequest["actor"] = "public"): BookingRequest => ({
    actor,
    shopId: ctx.shop.id,
    tripId: trip.id,
    fullName,
  });
  const seated = async () =>
    (await ctx.db.select().from(bookings).where(eq(bookings.tripId, trip.id))).length;
  return { seat, seated, holdUntil: new Date(nowDate().getTime() + 24 * HOUR) };
}

const refused = { ok: false, reason: "trip_unavailable", failedIndex: -1 };

describe("createBookingParty refusals no form should reach", () => {
  it("books nobody for a party of none", async () => {
    expect(await createBookingParty(ctx.db, [])).toEqual(refused);
  });

  it("puts no payment hold on a diver booking alone", async () => {
    const { seat, seated, holdUntil } = await departure();
    expect(await createBookingParty(ctx.db, [seat("Solo Diver")], { holdUntil })).toEqual(refused);
    expect(await seated()).toBe(0);
  });

  it("puts no payment hold on a party the desk seated any part of", async () => {
    const { seat, seated, holdUntil } = await departure();
    const party = [seat("Online Lead"), seat("Desk Companion", "staff")];
    expect(await createBookingParty(ctx.db, party, { holdUntil })).toEqual(refused);
    expect(await seated()).toBe(0);
  });

  it("lets a fault that is no refusal through, with nobody seated", async () => {
    const { seat, seated } = await departure();
    const broken = { ...seat("Broken Row"), minorDeclared: true, declaredAge: 999 };
    await expect(createBookingParty(ctx.db, [seat("Good Row"), broken])).rejects.toThrow();
    expect(await seated()).toBe(0);
  });
});
