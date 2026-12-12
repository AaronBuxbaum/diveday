import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

describe("demoIdentity", () => {
  it.each([
    ["the demo slug", 'export const SHOP = "blue-mantis";\n'],
    ["a demo login", "export const login = 'owner@demo.invalid';\n"],
  ])("refuses a copy of %s in a script", (_name, source) => {
    expect(refusals({ "scripts/contact-sheet.mjs": source }, "demoIdentity")).toEqual([
      "scripts/contact-sheet.mjs:1",
    ]);
  });

  it("leaves a route that contains the slug, a script test and the app alone", () => {
    expect(
      refusals(
        {
          "scripts/routes.mjs": 'export const route = "/shop/blue-mantis/staffing";\n',
          "scripts/contact-sheet.test.mjs": 'export const SHOP = "blue-mantis";\n',
          "src/db/seed/shop.ts": 'export const SHOP = "blue-mantis";\n',
        },
        "demoIdentity",
      ),
    ).toEqual([]);
  });
});
