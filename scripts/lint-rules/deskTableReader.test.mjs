import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const source =
  'import { activityEventsAllAudiences } from "@/db/schema";\nexport const t = activityEventsAllAudiences;\n';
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
    "src/db/schema/bookings.ts",
    "src/db/seed/reef-week.ts",
    "src/db/trips/trips.test-support.ts",
  ])("refuses a new direct reader of the activity table in %s", (file) => {
    expect(refused(file)).toBe(true);
  });

  it.each([
    "src/db/day/shop-activity.ts",
    "src/features/day/today-catch-up.ts",
    "src/db/schema/activity.ts",
    "src/db/seed/desk-trail.ts",
    "src/db/export/tables.ts",
    "src/db/day/shop-activity.test.ts",
  ])("leaves the named staff reader %s alone", (file) => {
    expect(refused(file)).toBe(false);
  });
});
