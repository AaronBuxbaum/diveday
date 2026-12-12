import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/lib/boarding/roll-call.ts";

describe("selfContained", () => {
  it.each([
    [
      "a value import",
      'import { randomUUID } from "node:crypto";\nexport const id = randomUUID;\n',
    ],
    ["a type import", 'import type { Trip } from "@/db/schema";\nexport type T = Trip;\n'],
    ["a re-export", 'export { x } from "./other";\n'],
    ["a star re-export", 'export * from "./other";\n'],
    ["a require", 'export const c = require("node:crypto");\n'],
    ["a dynamic import", 'export const c = () => import("node:crypto");\n'],
  ])("refuses %s in either self-contained module", (_name, source) => {
    expect(refusals({ [FILE]: source }, "selfContained")).not.toEqual([]);
    expect(refusals({ "src/db/seed/identifiers.ts": source }, "selfContained")).not.toEqual([]);
  });

  it("leaves a module with no imports, and every other module, alone", () => {
    expect(
      refusals(
        {
          [FILE]: 'export const RETRACTION_SUPERSEDED = "retraction_superseded";\n',
          "src/lib/boarding/manifests.ts":
            'import { x } from "./roll-call";\nexport const y = x;\n',
        },
        "selfContained",
      ),
    ).toEqual([]);
  });
});
