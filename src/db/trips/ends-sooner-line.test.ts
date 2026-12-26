import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { activityEvents } from "@/db/schema/index";
import { activityLine } from "@/i18n/activity-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import { mustExist } from "@/lib/platform/must-exist";
import { EVERY_WEEKDAY } from "@/lib/trips/recurrence";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { cancelOffCadenceSeriesTrips, createTripSeries, editSeriesCadence } from "./trips";

const ctx = fileScopedShopContext();

it("does not say the days changed when only the last date did", async () => {
  const { db, shop } = ctx;
  const calledByPersonId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const run = mustExist(
    await createTripSeries(db, {
      shopId: shop.id,
      title: "Daily reef",
      capacity: 8,
      plannedDives: 2,
      frequency: "weekly",
      intervalWeeks: 1,
      weekdays: EVERY_WEEKDAY,
      anchorDate: "2026-08-03",
      endsOn: "2026-08-16",
      timeZone: shop.timezone,
      template: {
        startsAt: new Date("2026-08-03T12:00:00Z"),
        endsAt: new Date("2026-08-03T15:00:00Z"),
      },
    }),
    "a run",
  );
  await editSeriesCadence(db, shop.id, run.series.id, {
    intervalWeeks: 1,
    weekdays: EVERY_WEEKDAY,
    endsOn: "2026-08-14",
  });
  const off = await cancelOffCadenceSeriesTrips(db, {
    shopId: shop.id,
    seriesId: run.series.id,
    calledByPersonId,
    provider: fakeEmail().provider,
  });
  const lines = await db
    .select()
    .from(activityEvents)
    .where(eq(activityEvents.tripId, off.tripIds[0] ?? ""));
  const said = lines.map((l) => activityLine(staffTranslator("en-US"), l));
  expect(off.cancelled).toBe(2);
  expect(said).not.toEqual([]);
  expect(said.join()).not.toContain("changing the days it repeats");
});
