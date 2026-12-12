import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

describe("a browser spec reads seed constants from identifiers", () => {
  it.each(["../src/db/seed", "../src/db/seed/index", "../src/db/seed/listed-shops"])(
    "refuses %s in a spec",
    (source) => {
      expect(
        refusals(
          { "e2e/visual-recap.spec.ts": `import { X } from "${source}";\nexport const x = X;\n` },
          "noRestrictedImports",
        ),
      ).toEqual(["e2e/visual-recap.spec.ts:1"]);
    },
  );

  it("leaves identifiers, and the playwright rule beside it, as they were", () => {
    expect(
      refusals(
        {
          "e2e/visual-recap.spec.ts":
            'import { LISTED_SHOP_SLUGS } from "../src/db/seed/identifiers";\nexport const x = LISTED_SHOP_SLUGS;\n',
        },
        "noRestrictedImports",
      ),
    ).toEqual([]);
    expect(
      refusals(
        { "e2e/a.spec.ts": 'import { test } from "@playwright/test";\nexport const t = test;\n' },
        "noRestrictedImports",
      ),
    ).toEqual(["e2e/a.spec.ts:1"]);
  });
});
