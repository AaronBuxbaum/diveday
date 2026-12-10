import { describe, expect, it } from "vitest";

import { refusals } from "./lint-rules/lint-fixtures.mjs";

const staffRead =
  'import { activityEventsAllAudiences } from "@/db/schema";\nexport const t = activityEventsAllAudiences;\n';
const staffReadThroughIndex =
  'import { activityEventsAllAudiences as all } from "@/db/schema/index";\nexport const t = all;\n';
const diverRead =
  'import { diverActivityEvents } from "@/db/schema";\nexport const t = diverActivityEvents;\n';

describe("staff activity lines stay out of routes, components and lib helpers", () => {
  it.each([
    "src/app/s/[shopSlug]/page.tsx",
    "src/app/(token)/recap/[token]/reader.ts",
    "src/components/Trail.tsx",
    "src/lib/records/x.ts",
  ])("refuses the all-audiences table in %s", (file) => {
    expect(
      refusals(
        { [file]: staffRead, [`${file}.b.ts`]: staffReadThroughIndex },
        "noRestrictedImports",
      ).sort(),
    ).toEqual([`${file}:1`, `${file}.b.ts:1`].sort());
  });

  it("leaves the diver view, src/db, src/features and tests alone", () => {
    expect(
      refusals(
        {
          "src/app/s/[shopSlug]/page.tsx": diverRead,
          "src/db/day/x.ts": staffRead,
          "src/features/day/x.ts": staffRead,
          "src/app/shop/x.test.ts": staffRead,
        },
        "noRestrictedImports",
      ),
    ).toEqual([]);
  });
});
