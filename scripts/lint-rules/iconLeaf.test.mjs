import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const RULE = "iconLeaf";
const LEAF = "src/components/DiveDayIcon.tsx";
const REAL = readFileSync(path.join(import.meta.dirname, "..", "..", LEAF), "utf8");

const refusedLines = (contents, file = LEAF) => {
  const { diagnostics, errored } = lintFixtures({ [file]: contents });
  expect(errored).toEqual([]);
  return diagnostics.filter((d) => d.rule === RULE).map((d) => d.line);
};

describe(RULE, () => {
  it.each([
    [
      "the destination icon, relative",
      'import { StaffDestinationIcon } from "./StaffDestinationIcon";',
    ],
    [
      "the destination icon, aliased",
      "import { StaffDestinationIcon } from '@/components/StaffDestinationIcon';",
    ],
    [
      "the destination record",
      'import type { StaffDestinationId } from "@/lib/platform/staff-destinations";',
    ],
    ["a re-export", 'export { STAFF_DESTINATIONS } from "@/lib/platform/staff-destinations";'],
    ["a side-effect import", 'import "./StaffDestinationIcon";'],
  ])("refuses %s at the top of the real leaf", (_name, line) => {
    expect(refusedLines(`${line}\n${REAL}`)).toEqual([1]);
  });

  it("refuses a dynamic import inside a function declaration", () => {
    const body = `${REAL}\nexport async function later() {\n  return import("@/lib/platform/staff-destinations");\n}\n`;
    expect(refusedLines(body)).toEqual([REAL.split("\n").length + 2]);
  });

  it("leaves the real leaf, other imports and other files alone", () => {
    expect(refusedLines(REAL)).toEqual([]);
    expect(refusedLines(`import { cn } from "@/lib/utils";\n${REAL}`)).toEqual([]);
    expect(
      refusedLines(
        'import { StaffDestinationIcon } from "./StaffDestinationIcon";\nexport const x = StaffDestinationIcon;\n',
        "src/components/ShopNav.tsx",
      ),
    ).toEqual([]);
  });
});
