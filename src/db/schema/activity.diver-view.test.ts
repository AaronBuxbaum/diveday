// @vitest-environment node
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { activityEventsAllAudiences, diverActivityEvents, shops } from "@/db/schema";
import { DESK_ONLY_CODES } from "@/lib/records/activity";
import { unseededTestDb } from "@/test/db";

describe("diverActivityEvents", () => {
  it("holds a diver line and never a staff line or a desk line", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Audience Reef", slug: `audience-${randomUUID()}`, timezone: "UTC" })
      .returning();
    if (!shop) throw new Error("shop insert failed");
    const line = { shopId: shop.id, systemReason: "audience test", params: {} };
    const [staff, desk, diver] = await db
      .insert(activityEventsAllAudiences)
      .values([
        { ...line, code: "seat_added", audience: "staff" },
        { ...line, code: DESK_ONLY_CODES[0], audience: "staff" },
        { ...line, code: "seat_added", audience: "diver" },
      ])
      .returning({ id: activityEventsAllAudiences.id });
    if (!staff || !desk || !diver) throw new Error("activity insert failed");

    const visible = await db
      .select({ id: diverActivityEvents.id })
      .from(diverActivityEvents)
      .where(eq(diverActivityEvents.shopId, shop.id));

    expect(visible).toEqual([{ id: diver.id }]);
  });

  it("refuses a desk line written for the diver audience", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Desk Reef", slug: `desk-${randomUUID()}`, timezone: "UTC" })
      .returning();
    if (!shop) throw new Error("shop insert failed");

    await expect(
      db.insert(activityEventsAllAudiences).values({
        shopId: shop.id,
        systemReason: "audience test",
        params: {},
        code: DESK_ONLY_CODES[0],
        audience: "diver",
      }),
    ).rejects.toThrow();
  });
});
