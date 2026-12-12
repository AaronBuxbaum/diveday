import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const bare = 'export const t = { createdAt: timestamp("created_at").notNull().defaultNow() };\n';

describe("schemaClock", () => {
  it("refuses a bare defaultNow in a schema module", () => {
    expect(refusals({ "src/db/schema/gear.ts": bare }, "schemaClock")).toEqual([
      "src/db/schema/gear.ts:1",
    ]);
  });

  it("leaves appNowTimestamp, its own module and code outside the schema alone", () => {
    expect(
      refusals(
        {
          "src/db/schema/gear.ts":
            'export const t = { createdAt: appNowTimestamp("created_at") };\n',
          "src/db/schema/columns.ts": bare,
          "src/db/gear/gear.ts": bare,
        },
        "schemaClock",
      ),
    ).toEqual([]);
  });
});
