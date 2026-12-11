// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { activityEventsAllAudiences } from "@/db/schema/index";
import { HOUR_MS } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fallsBelowSessionLevel, studentsBelowSessionLevel } from "./level-follow";
import {
  OPEN_SESSION_OFFSET_MS,
  openCourseAwaitingAnOpenWaterTemplate,
} from "./level-follow.test-support";

const ctx = fileScopedShopContext();

async function levelLines(db: AppDb, shopId: string, tripId: string) {
  return db
    .select({ params: activityEventsAllAudiences.params })
    .from(activityEventsAllAudiences)
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, shopId),
        eq(activityEventsAllAudiences.tripId, tripId),
        eq(activityEventsAllAudiences.code, "session_level_followed_course"),
      ),
    );
}

async function namedOn(db: AppDb, shopId: string, courseId: string, tripId: string) {
  const students = await studentsBelowSessionLevel(db, shopId, courseId);
  return students.filter((student) => student.tripId === tripId);
}

async function bookUncarded(db: AppDb, shopId: string, tripId: string) {
  const booked = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId,
    fullName: "Uncarded Student",
    email: "uncarded.student@example.com",
  });
  if (!booked.ok) throw new Error(`booking refused: ${booked.reason}`);
}

describe("a session that follows its course's new level tells the desk", () => {
  it("writes one activity line per changed session and names the student now below it", async () => {
    const { db, shopId, courseId, session, pull } =
      await openCourseAwaitingAnOpenWaterTemplate(ctx);
    const open = await session(OPEN_SESSION_OFFSET_MS);
    await bookUncarded(db, shopId, open);
    expect(await namedOn(db, shopId, courseId, open)).toEqual([]);

    await pull();

    expect((await levelLines(db, shopId, open)).map((line) => line.params)).toEqual([
      expect.objectContaining({ from: "none", to: "open_water" }),
    ]);
    expect(await namedOn(db, shopId, courseId, open)).toEqual([
      expect.objectContaining({ tripId: open, fullName: "Uncarded Student" }),
    ]);
  });

  it("leaves a started session alone: no line, and its student is not named", async () => {
    const { db, shopId, courseId, session, pull } =
      await openCourseAwaitingAnOpenWaterTemplate(ctx);
    const started = await session(2 * HOUR_MS);
    await bookUncarded(db, shopId, started);
    advanceClock(2 * HOUR_MS);

    await pull();

    expect(await levelLines(db, shopId, started)).toEqual([]);
    expect(await namedOn(db, shopId, courseId, started)).toEqual([]);
  });

  it("names nobody when the changed session has no one booked", async () => {
    const { db, shopId, courseId, session, pull } =
      await openCourseAwaitingAnOpenWaterTemplate(ctx);
    const open = await session(OPEN_SESSION_OFFSET_MS);

    await pull();

    expect(await levelLines(db, shopId, open)).toHaveLength(1);
    expect(await namedOn(db, shopId, courseId, open)).toEqual([]);
  });
});

describe("who counts as below a session's level", () => {
  it("counts a missing, too-low or not-yet card", () => {
    expect(fallsBelowSessionLevel(["certification_missing"])).toBe(true);
    expect(fallsBelowSessionLevel(["waiver_not_sent", "certification_insufficient"])).toBe(true);
    expect(fallsBelowSessionLevel(["certification_not_yet"])).toBe(true);
  });

  it("leaves out a student in training for the level and a card nobody has compared yet", () => {
    expect(fallsBelowSessionLevel(["certification_in_training"])).toBe(false);
    expect(fallsBelowSessionLevel(["certification_self_declared"])).toBe(false);
    expect(fallsBelowSessionLevel([])).toBe(false);
  });
});
