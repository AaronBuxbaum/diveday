import { describe, expect, it } from "vitest";
import { listCalendarFeeds } from "@/features/crew-and-boats/calendar-sync";
import { readShopConnections } from "@/features/shop-setup/connections/store";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { holdAStaffCalendarFeed, holdNoStaffCalendarFeed } from "./staff-calendar-feed";

const ctx = fileScopedShopContext();

describe("staff calendar feed fact", () => {
  it("leaves the shop with one live feed however often it is asked", async () => {
    const { db, shop } = ctx;
    const ownerId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);

    await holdAStaffCalendarFeed(db, shop.id, ownerId);
    await holdAStaffCalendarFeed(db, shop.id, ownerId);

    expect(await listCalendarFeeds(db, { shopId: shop.id, personId: ownerId })).toHaveLength(1);
    const connections = await readShopConnections(db, shop.id);
    expect(connections.find((row) => row.provider === "calendarFeeds")?.state).toBe("connected");
  });

  it("leaves the shop with no live feed after one was held", async () => {
    const { db, shop } = ctx;
    const ownerId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);

    await holdAStaffCalendarFeed(db, shop.id, ownerId);
    await holdNoStaffCalendarFeed(db, shop.id, ownerId);

    expect(await listCalendarFeeds(db, { shopId: shop.id, personId: ownerId })).toHaveLength(0);
  });
});
