import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const source = 'import { activityEvents } from "@/db/schema";\nexport const t = activityEvents;\n';
const refused = (file) => refusals({ [file]: source }, "deskTableReader").length > 0;

describe("deskTableReader", () => {
  it.each([
    "src/features/after-the-dive/recap-after-state.ts",
    "src/features/trips/trip-guests/store.ts",
    "src/lib/bookings/summary.ts",
    "src/db/bookings/bookings/cancel.ts",
    "src/app/shop/[shopSlug]/activity/page-body.tsx",
    "src/db/export/diver-files.ts",
    "src/db/export/shared-files.ts",
    "src/db/trips/new-scan.ts",
    "src/features/money/new-report.ts",
    "src/db/schema/bookings.ts",
    "src/db/trips/trips.test-support.ts",
  ])("refuses a new direct reader of the activity table in %s", (file) => {
    expect(refused(file)).toBe(true);
  });

  it.each([
    "src/db/day/new-reader.ts",
    "src/features/records/new-sweep.ts",
    "src/db/trips/trip-read-marks.ts",
    "src/features/day/today-catch-up.ts",
    "src/db/schema/activity.ts",
    "src/db/seed/desk-trail.ts",
    "src/db/export/tables.ts",
    "src/db/day/shop-activity.test.ts",
  ])("leaves the staff reader %s alone", (file) => {
    expect(refused(file)).toBe(false);
  });
});
