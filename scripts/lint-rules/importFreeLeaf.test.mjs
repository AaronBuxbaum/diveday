import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const LEAF = "src/lib/certifications/certification-levels.ts";
const REAL = readFileSync(path.join(import.meta.dirname, "..", "..", LEAF), "utf8");

const REFUSED = {
  "a named import": 'import { x } from "./readiness";',
  "a type-only import": 'import type { Level } from "./readiness";',
  "a namespace import": 'import * as crypto from "node:crypto";',
  "a side-effect import": 'import "./readiness";',
  "a default import": 'import readiness from "./readiness";',
  "an import-equals": 'import crypto = require("node:crypto");',
  "an import inside a function declaration's file":
    'export function rank() { return 1; }\nimport { y } from "@/lib/boarding/readiness";',
};

const lint = (body, file = LEAF) => refusals({ [file]: body }, "importFreeLeaf");

describe("importFreeLeaf", () => {
  it.each(Object.entries(REFUSED))("refuses %s in the leaf", (_name, body) => {
    expect(lint(`${REAL}\n${body}\n`)).toHaveLength(1);
  });

  it("leaves the real leaf, a dynamic import, and the same import in another file alone", () => {
    expect(lint(REAL)).toEqual([]);
    expect(lint(`${REAL}\nexport const later = () => import("./readiness");\n`)).toEqual([]);
    expect(
      lint(
        'import { x } from "./readiness";\nexport const y = x;\n',
        "src/lib/certifications/certification-options.ts",
      ),
    ).toEqual([]);
  });
});
