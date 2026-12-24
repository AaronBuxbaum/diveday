import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courses, executedDives, tripsWithDeleted } from "@/db/schema";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertEach, insertTrip } from "@/test/rows";
import { returnedTrip } from "@/test/substrate-fixtures/db/roll-call-test-fixtures";
import { readMorningReport } from "./store";

const ctx = fileScopedShopContext();

async function loggedDive(options: { endedHoursAgo: number; visibility: string }) {
  const made = await returnedTrip(ctx.db, ctx.shop.id, {
    endedHoursAgo: options.endedHoursAgo,
    divers: 1,
    title: `Report fixture ${options.visibility}`,
  });
  await ctx.db.insert(executedDives).values({
    shopId: ctx.shop.id,
    tripId: made.trip.id,
    diveNumber: 1,
    exitedAt: new Date(made.trip.endsAt.getTime() - 60 * 60 * 1000),
    observedConditions: { visibility: options.visibility, current: "Light" },
    observedSpeciesEntries: [{ slug: "green-sea-turtle", name: null }],
  });
  return made.trip;
}

const report = () =>
  readMorningReport(ctx.db, { shopId: ctx.shop.id, timeZone: ctx.shop.timezone, now: nowDate() });

const visibilities = (found: Awaited<ReturnType<typeof report>>) =>
  found.days.flatMap((day) => day.dives.map((dive) => dive.visibility));

describe("readMorningReport", () => {
  it("carries what the crew wrote this week, in their own words", async () => {
    await loggedDive({ endedHoursAgo: 2, visibility: "Twenty-two metres plus" });
    const found = await report();
    expect(visibilities(found)).toContain("Twenty-two metres plus");
  });

  it("leaves out a private charter and a dive older than the week", async () => {
    const charter = await loggedDive({ endedHoursAgo: 2, visibility: "Charter vis" });
    await ctx.db
      .update(tripsWithDeleted)
      .set({ isPrivate: true })
      .where(eq(tripsWithDeleted.id, charter.id));
    await loggedDive({ endedHoursAgo: 24 * 9, visibility: "Old vis" });
    const found = await report();
    expect(visibilities(found)).not.toContain("Charter vis");
    expect(visibilities(found)).not.toContain("Old vis");
  });

  it("names the next departure with a seat to sell", async () => {
    const found = await report();
    if (found.next) {
      expect(found.next.seatsLeft).toBeGreaterThan(0);
      expect(found.next.startsAt.getTime()).toBeGreaterThan(nowDate().getTime() - 60 * 60 * 1000);
    }
  });

  it("passes over a departure on a weather hold and a course for the next fun dive with space", async () => {
    const [course] = await ctx.db
      .select({ id: courses.id })
      .from(courses)
      .where(eq(courses.shopId, ctx.shop.id))
      .limit(1);
    if (!course) throw new Error("seed course missing");
    const soon = (minutes: number) => new Date(nowMs() + minutes * 60 * 1000);
    const departure = (title: string, minutes: number) => ({
      shopId: ctx.shop.id,
      title,
      startsAt: soon(minutes),
      endsAt: soon(minutes + 240),
      capacity: 12,
      plannedDives: 2,
      priceCents: 13000,
    });
    await insertEach(
      [
        { ...departure("Held two-tank", 1), conditionsHold: true },
        { ...departure("Open Water session", 2), courseId: course.id },
        departure("Fun two-tank", 3),
      ],
      (row) => insertTrip(ctx.db, row.shopId, row),
    );
    const found = await report();
    expect(found.next?.title).toBe("Fun two-tank");
  });
});
