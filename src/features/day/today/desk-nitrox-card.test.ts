import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, cards } from "@/db/schema";
import type { Role } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { unfilteredToday } from "./today.test-support";
import { getTodayWork } from "./today-reader";

const ctx = fileScopedShopContext();

const todayFor = (roles: readonly Role[]) =>
  getTodayWork(ctx.db, { ...unfilteredToday(ctx.shop), roles });

describe("the front desk's Today and a nitrox card nobody has checked", () => {
  it("shows the counter who gets air unless their nitrox card is verified", async () => {
    const tripIds = (await todayFor(["owner"])).departures.map((departure) => departure.tripId);
    const onToday = and(
      inArray(bookings.tripId, tripIds),
      eq(bookings.participantType, "diver"),
      eq(bookings.status, "booked"),
    );
    const seats = await ctx.db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(onToday);
    await ctx.db.delete(cards).where(
      and(
        eq(cards.kind, "nitrox"),
        inArray(
          cards.personId,
          seats.map((seat) => seat.personId),
        ),
      ),
    );
    await ctx.db.update(bookings).set({ wantsNitrox: true }).where(onToday);
    const nitroxRows = async (roles: readonly Role[]) =>
      (await todayFor(roles)).actions.filter((row) => row.kind === "nitrox_gate").length;
    expect(await nitroxRows(["owner"])).toBeGreaterThan(0);
    expect(await nitroxRows(["crew"])).toBeGreaterThan(0);
    expect(await nitroxRows(["desk"])).toBeGreaterThan(0);
  });
});
