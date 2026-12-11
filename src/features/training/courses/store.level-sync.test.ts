// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { tripRequirements } from "@/db/schema/index";
import { HOUR_MS, MINUTE_MS } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  DAY_MS,
  OPEN_SESSION_OFFSET_MS,
  openCourseAwaitingAnOpenWaterTemplate,
  sessionLevel,
} from "./level-follow.test-support";

const ctx = fileScopedShopContext();

describe("a course session's level follows its course until it starts", () => {
  it("raises an open session's level with its course, so the sale and the dock agree", async () => {
    const { db, shopId, session, pull } = await openCourseAwaitingAnOpenWaterTemplate(ctx);
    const open = await session(OPEN_SESSION_OFFSET_MS);
    expect(await sessionLevel(db, shopId, open)).toBeNull();

    expect((await pull()).status).toBe("updated");

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId,
        tripId: open,
        fullName: "Uncarded Student",
        email: "uncarded.student@example.com",
      }),
    ).toEqual({ ok: false, reason: "course_prerequisite" });
    expect(await sessionLevel(db, shopId, open)).toBe("open_water");
  });

  it("keeps a stricter level the shop chose for one session", async () => {
    const { db, shopId, session, pull } = await openCourseAwaitingAnOpenWaterTemplate(ctx);
    const rescueOnly = await session(OPEN_SESSION_OFFSET_MS);
    await db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: "rescue" })
      .where(and(eq(tripRequirements.tripId, rescueOnly), eq(tripRequirements.shopId, shopId)));

    await pull();

    expect(await sessionLevel(db, shopId, rescueOnly)).toBe("rescue");
  });

  it("leaves a session that has sailed with the level it sailed under", async () => {
    const { db, shopId, session, pull } = await openCourseAwaitingAnOpenWaterTemplate(ctx);
    const sailed = await session(-2 * DAY_MS);

    await pull();

    expect(await sessionLevel(db, shopId, sailed)).toBeNull();
  });

  it("still changes a session a minute before it starts", async () => {
    const { db, shopId, session, pull } = await openCourseAwaitingAnOpenWaterTemplate(ctx);
    const soon = await session(2 * HOUR_MS);
    advanceClock(2 * HOUR_MS - MINUTE_MS);

    await pull();

    expect(await sessionLevel(db, shopId, soon)).toBe("open_water");
  });

  for (const [moment, sinceStartMs] of [
    ["at its start", 0],
    ["half an hour into boarding", 30 * MINUTE_MS],
  ] as const) {
    it(`leaves a session ${moment} with the level it opened under`, async () => {
      const { db, shopId, session, pull } = await openCourseAwaitingAnOpenWaterTemplate(ctx);
      const started = await session(2 * HOUR_MS);
      advanceClock(2 * HOUR_MS + sinceStartMs);

      await pull();

      expect(await sessionLevel(db, shopId, started)).toBeNull();
    });
  }
});
