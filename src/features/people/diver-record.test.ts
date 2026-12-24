import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { peopleWithRemoved } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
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
  it("gives the Collect act somewhere to go only for a reader who can raise the invoice", async () => {
    const { db, shop } = ctx;
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!person) throw new Error("seeded person missing");
    const goesSomewhere = async (email: string) => {
      const record = await getDiverRecord(db, shop, person.id, {
        viewerPersonId: await seededStaffPersonId(db, shop.id, email),
        activityPage: 1,
        bookingPage: 1,
        now: nowDate(),
      });
      if (record?.kind !== "record") throw new Error("expected a record");
      return record.collectHasSomewhereToGo;
    };

    await connectStripe(db, shop);

    expect(await goesSomewhere(SEEDED_OWNER_EMAIL)).toBe(true);
    expect(await goesSomewhere(SEEDED_CAPTAIN_EMAIL)).toBe(false);
  });
});
