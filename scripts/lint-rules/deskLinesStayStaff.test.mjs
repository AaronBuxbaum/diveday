import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const DIVER_FACING = [
  "src/app/s/[shopSlug]/trips/[id]/page.tsx",
  "src/app/(token)/ready/[token]/actions.ts",
  "src/features/messages/reminders.ts",
  "src/lib/messages/copy.ts",
  "src/db/messages/outbox.ts",
  "src/features/public-site/schedule.ts",
  "src/lib/public-site/links.ts",
  "src/lib/after-the-dive/recap.ts",
  "src/features/after-the-dive/recap/recap-send.store.ts",
  "src/features/after-the-dive/recap-after-state.ts",
  "src/features/money/checkout-recovery/send.ts",
  "src/features/gear/work-order-follow-up/send.ts",
];

describe("deskLinesStayStaff", () => {
  it.each([
    [
      "the table",
      'import { activityEventsAllAudiences } from "@/db/schema";\nexport const t = activityEventsAllAudiences;\n',
    ],
    [
      "the read marks",
      'import { readMark } from "@/db/trips/trip-read-marks";\nexport const t = readMark;\n',
    ],
    [
      "the catch-up",
      'import { catchUp } from "@/features/day/today-catch-up";\nexport const t = catchUp;\n',
    ],
    [
      "the shop trail",
      'import { trail } from "@/db/day/shop-activity";\nexport const t = trail;\n',
    ],
    ["a trail reader", "export const t = (db) => listTripActivity(db, 'x');\n"],
    ["the paged reader", "export const t = (db) => pagedDiverActivity(db, 'x');\n"],
  ])("refuses %s on a diver-facing route", (_name, source) => {
    const seen = refusals(
      Object.fromEntries(DIVER_FACING.map((file) => [file, source])),
      "deskLinesStayStaff",
    );
    expect([...new Set(seen.map((line) => line.split(":")[0]))].sort()).toEqual(
      [...DIVER_FACING].sort(),
    );
  });

  it("leaves staff routes and diver-facing tests alone", () => {
    const source = 'import { trail } from "@/db/day/shop-activity";\nexport const t = trail;\n';
    expect(
      refusals(
        {
          "src/app/shop/[shopSlug]/activity/page-body.tsx": source,
          "src/app/(token)/waivers/[token]/actions.signing.test.ts": source,
        },
        "deskLinesStayStaff",
      ),
    ).toEqual([]);
  });
});
