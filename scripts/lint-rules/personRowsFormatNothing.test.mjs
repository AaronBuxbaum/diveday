import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const ROWS = "src/components/person/rows.tsx";
const REAL = readFileSync(path.join(import.meta.dirname, "..", "..", ROWS), "utf8");
const RULE = "personRowsFormatNothing";

const REFUSED = {
  "an Intl formatter": "const f = new Intl.DateTimeFormat(locale);",
  "a number formatter": 'const f = new Intl.NumberFormat("en-US", { style: "currency" });',
  "a date": "const d = new Date(value);",
  "a bare new Date": "const d = new Date;",
  "the clock": "const d = nowDate();",
  "a toLocaleDateString": "const s = value.toLocaleDateString();",
  "a toLocaleString with options":
    'const s = amount.toLocaleString("en-US", { maximumFractionDigits: 0 });',
  "a readiness key": 'const s = t("shared.readiness.blocked");',
  "a readiness key in a template": "const s = t(`shared.readiness.${status}`);",
  "the level map": "const k = CERTIFICATION_LEVEL_KEYS[level];",
  "the specialty map, imported": 'import { SPECIALTY_KEYS } from "@/i18n/readiness-labels";',
  "a member read of the map": "const k = labels.SPECIALTY_KEYS[x];",
};

/** Each refused line on its own line after `REAL`, as `{ body, lines: { name: line } }`. */
function planted(wrap) {
  const head = REAL.split("\n").length;
  const lines = {};
  const body = Object.entries(REFUSED).map(([name, line], index) => {
    lines[name] = head + index + 1;
    return wrap(line);
  });
  return { body: `${REAL}\n${body.join("\n")}\n`, lines };
}

function diagnosticsPer(files) {
  const { diagnostics, errored } = lintFixtures(files);
  expect(errored).toEqual([]);
  return diagnostics.filter((diagnostic) => diagnostic.rule === RULE);
}

describe(RULE, () => {
  it.each([
    ["at the top", (line) => line],
    [
      "in a function declaration",
      (line) => (line.startsWith("import") ? line : `export function R() { ${line} return null; }`),
    ],
  ])("refuses each shape %s, on its own line", (_where, wrap) => {
    const { body, lines } = planted(wrap);
    const found = new Set(diagnosticsPer({ [ROWS]: body }).map((diagnostic) => diagnostic.line));
    for (const [name, line] of Object.entries(lines)) expect(found.has(line), name).toBe(true);
  });

  it("leaves the real rows, and a caller formatting what it passes in, alone", () => {
    expect(diagnosticsPer({ [ROWS]: REAL })).toEqual([]);
    expect(
      diagnosticsPer({
        "src/components/person/PersonPage.tsx":
          'const d = new Intl.DateTimeFormat(locale).format(new Date(at));\nconst k = t("shared.readiness.ready");\n',
      }),
    ).toEqual([]);
    expect(
      diagnosticsPer({
        [ROWS]: `${REAL}\nconst s = date.toISOString();\nconst t2 = "shared readiness";\n`,
      }),
    ).toEqual([]);
  });
});
