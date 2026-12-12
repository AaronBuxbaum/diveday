// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { activityEventsAllAudiences, shops } from "@/db/schema";
import { DESK_ONLY_CODES } from "@/lib/records/activity";
import { unseededTestDb } from "@/test/db";

describe("activity_events_desk_is_staff", () => {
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
