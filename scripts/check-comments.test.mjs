import { describe, expect, it } from "vitest";
import {
  commentLines,
  compareComments,
  compareHistory,
  countComments,
  countHistoryMarkers,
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

  it("holds src and e2e source, not content data, scripts or docs", () => {
    expect(isHeld("src/lib/a.ts")).toBe(true);
    expect(isHeld("src/lib/a.test.ts")).toBe(true);
    expect(isHeld("e2e/trip.spec.ts")).toBe(true);
    expect(isHeld("src/content/sites/reef.ts")).toBe(false);
    expect(isHeld("scripts/check-comments.mjs")).toBe(false);
    expect(isHeld("src/i18n/locales/en-US/diver.json")).toBe(false);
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
