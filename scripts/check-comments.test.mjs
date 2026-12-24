import { describe, expect, it } from "vitest";
import {
  commentLines,
  compareComments,
  compareHistory,
  compareLintIgnores,
  countComments,
  countHistoryMarkers,
  countLintIgnores,
  holdsHistory,
  isHeld,
} from "./check-comments.mjs";

const DECISIONS = new Set(["20261119-offline-roll-call-review", "20260815-no-legacy"]);

describe("which comment lines count", () => {
  it("counts every line of prose in line, block and JSX comments", () => {
    const source = [
      "// The checkpoint stays open until every crew member is counted.",
      "/**",
      " * Seats a walk-up.",
      " *",
      " * @param {string} id",
      " */",
      "{/* Muted, not bold. */}",
      "const x = 1; // tail",
    ].join("\n");
    expect(countComments(source, DECISIONS)).toBe(5);
  });

  it("leaves tool directives and a line citing an ADR or H- decision uncounted", () => {
    const source = [
      "// biome-ignore lint/suspicious/noExplicitAny: the vendor type is wrong",
      "// @ts-expect-error the fixture is partial on purpose",
      "// @vitest-environment jsdom",
      "// 20261119-offline-roll-call-review",
      "// Marks replay in order: H-20260815-no-legacy.",
    ].join("\n");
    expect(countComments(source, DECISIONS)).toBe(0);
  });

  it("leaves an exception tag with its reason uncounted, and counts one without", () => {
    const tag = "// effect-ok: over the limit when the rule was set";
    expect(countComments(tag, DECISIONS, "src/app/a/page.tsx")).toBe(0);
    expect(countComments("// effect-ok", DECISIONS, "src/app/a/page.tsx")).toBe(1);
  });

  it("leaves a check script's own registration lines uncounted, and nothing else like them", () => {
    const header = "// @guard comments\n// @rule domain\n// @guard-off the runner";
    expect(countComments(header, DECISIONS, "scripts/check-comments.mjs")).toBe(0);
    expect(countComments(header, DECISIONS, "src/app/a/page.tsx")).toBe(3);
    const prose = "// @rule of thumb: this works around the retry bug";
    expect(countComments(prose, DECISIONS, "scripts/check-comments.mjs")).toBe(1);
  });

  it("counts a tag no guard reads in that file", () => {
    const tag = "// effect-ok: over the limit when the rule was set";
    expect(countComments(tag, DECISIONS, "src/db/trips/trips.ts")).toBe(1);
    expect(countComments(tag, DECISIONS, "src/app/a/page.test.tsx")).toBe(1);
    expect(countComments("// english-ok: a name", DECISIONS, "src/app/a/page.tsx")).toBe(1);
  });

  it("leaves a mutation-ok line with its reason uncounted, and counts one without", () => {
    expect(countComments("// mutation-ok: nothing reads the copy's id", DECISIONS)).toBe(0);
    expect(countComments("// mutation-ok", DECISIONS)).toBe(1);
    expect(countComments("// mutation-ok: tiny", DECISIONS)).toBe(1);
    expect(countComments("/* mutation-ok: nothing reads the copy's id */", DECISIONS)).toBe(1);
    expect(countComments("/**\n * mutation-ok: nothing reads it\n */", DECISIONS)).toBe(1);
    expect(countComments("// this is mutation-ok: a reason in passing", DECISIONS)).toBe(1);
  });

  it("counts a line citing a decision id that does not exist", () => {
    expect(countComments("// see 20991231-made-up-reason", DECISIONS)).toBe(1);
  });

  it("counts issue numbers, dates, review citations and names as history", () => {
    const source = [
      "// A walk-up has no row (#2980, decided 2026-10-24), as Aaron asked.",
      "// ADR 20261119-offline-roll-call-review and H-20260815-no-legacy say why.",
      'const day = "2026-10-24";',
    ].join("\n");
    expect(countHistoryMarkers(source)).toBe(3);
    expect(holdsHistory("scripts/check-x.mjs")).toBe(true);
    expect(holdsHistory("docs/a.md")).toBe(false);
  });

  it("leaves code, URLs and strings alone", () => {
    const source = [
      'const url = "https://example.com/#1234";',
      "const n = a // b;",
      "const y = 2;",
    ].join("\n");
    expect(commentLines(source)).toEqual([" b;"]);
    expect(countComments(source, DECISIONS)).toBe(1);
  });

  it("holds src, e2e and scripts source, not content data, script tests or docs", () => {
    expect(isHeld("src/lib/a.ts")).toBe(true);
    expect(isHeld("src/lib/a.test.ts")).toBe(true);
    expect(isHeld("e2e/trip.spec.ts")).toBe(true);
    expect(isHeld("src/content/sites/reef.ts")).toBe(false);
    expect(isHeld("scripts/check-comments.mjs")).toBe(true);
    expect(isHeld("scripts/check-comments.test.mjs")).toBe(false);
    expect(isHeld("src/i18n/locales/en-US/diver.json")).toBe(false);
  });
});

describe("which lines switch a lint rule off", () => {
  it("counts a line, file-wide and JSX biome-ignore, and leaves its end marker and code alone", () => {
    const source = [
      "// biome-ignore lint/suspicious/noExplicitAny: the vendor type is wrong",
      "// biome-ignore-all lint/a11y/noSvgWithoutTitle: decorative",
      "{/* biome-ignore lint/suspicious/noArrayIndexKey: bars */}",
      "// biome-ignore-start lint/style/useNamingConvention: wire names",
      "// biome-ignore-end lint/style/useNamingConvention: wire names",
      'const note = "biome-ignore";',
      "// the biome-ignore pile fell",
    ].join("\n");
    expect(countLintIgnores(source)).toBe(4);
  });

  it("refuses a file that switches a rule off once more, naming the names the rules read", () => {
    const violations = compareLintIgnores([
      { file: "src/db/a.ts", before: 1, after: 2, added: false },
    ]);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatch(/src\/db\/a\.ts: 2 biome-ignore lines, 1 more than before/);
    expect(violations[0]).toMatch(/unshownOrder.*byPlace/);
  });

  it("lets a move carry an ignore along and a removal pass", () => {
    expect(
      compareLintIgnores([
        { file: "src/a.ts", before: 3, after: 0, added: false },
        { file: "src/b.ts", before: 0, after: 1, added: true },
      ]),
    ).toEqual([]);
  });
});

describe("what a change may do", () => {
  it("refuses a file whose comments grew, naming the fix", () => {
    const violations = compareComments([
      { file: "src/grew.ts", before: 4, after: 6, added: false },
      { file: "src/fell.ts", before: 9, after: 2, added: false },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/src\/grew\.ts: 6 comment lines, 2 more than before/);
    expect(violations[0]).toMatch(/rename, extract a named function/);
  });

  it("refuses a new file that brings comments nothing else gave up", () => {
    const violations = compareComments([{ file: "src/new.ts", before: 0, after: 3, added: true }]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/adds 3 comment lines in all; new files.*src\/new\.ts \(3\)/);
  });

  it("lets a split or a move carry its comments along", () => {
    expect(
      compareComments([
        { file: "src/big.ts", before: 10, after: 4, added: false },
        { file: "src/half.ts", before: 0, after: 6, added: true },
      ]),
    ).toEqual([]);
  });

  it("refuses history written into a comment line that was already there", () => {
    const violations = compareHistory([{ file: "src/a.ts", before: 0, after: 2, added: false }]);
    expect(violations[0]).toMatch(/src\/a\.ts: 2 issue numbers, dates/);
  });

  it("passes a change that only removes", () => {
    expect(compareComments([{ file: "src/a.ts", before: 5, after: 0, added: false }])).toEqual([]);
  });
});
