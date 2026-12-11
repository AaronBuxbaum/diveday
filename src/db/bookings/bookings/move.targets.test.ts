import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courses } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { listSeatMoveTargets } from "./move";

const ctx = fileScopedShopContext();
const DAY_MS = 24 * 60 * 60 * 1000;

describe("listSeatMoveTargets for a course session", () => {
  it("offers the other sessions of the same course, not a dive departure", async () => {
    const { db, shop } = ctx;
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Discover Scuba Diving")));
    if (!course) throw new Error("course missing");
    const session = async (days: number, title: string) => {
      const trip = await createTrip(db, {
        shopId: shop.id,
        courseId: course.id,
        title,
        startsAt: new Date(nowMs() + days * DAY_MS),
        endsAt: new Date(nowMs() + days * DAY_MS + 4 * 60 * 60 * 1000),
        capacity: 12,
        plannedDives: 2,
      });
      if (!trip) throw new Error("session failed");
      return trip;
    };
    const first = await session(180, "Discover Scuba — first");
    const second = await session(200, "Discover Scuba — second");
    const dive = (await upcomingTripsWithCounts(db, shop.id)).find((t) =>
      t.title.startsWith("Two-"),
    );
    if (!dive) throw new Error("seeded dive missing");

    const ids = (await listSeatMoveTargets(db, shop.id, first.id)).map((target) => target.id);
    expect(ids).toContain(second.id);
    expect(ids).not.toContain(dive.id);
  });
});
