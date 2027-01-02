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
      " * @param {string} id the seat to fill",
      " */",
      "{/* Muted, not bold. */}",
      "const x = 1; // tail",
    ].join("\n");
    expect(countComments(source, DECISIONS)).toBe(5);
  });

  it("leaves a type the checker reads uncounted, and counts prose after one", () => {
    const types = [
      "/** @typedef {{ file: string, added: boolean }} Change */",
      "/**",
      " * @param {{ run?: () => void }} options",
      " * @param {string} [name]",
      " * @returns {Promise<void>}",
      " */",
      "const found = /** @type {string[]} */ ([]);",
    ].join("\n");
    const inScript = (source) => countComments(source, DECISIONS, "scripts/a.mjs");
    expect(inScript(types)).toBe(0);
    expect(inScript("/** @param {...string} [names=] */")).toBe(0);
    expect(inScript("/** @returns {value is number} */")).toBe(0);
    expect(inScript("/** @returns {string} the newest one */")).toBe(1);
    expect(inScript("// @param {string} id, kept because callers pass it")).toBe(1);
    expect(inScript("// @type {we keep this because the refund raced}")).toBe(1);
    expect(countComments(types, DECISIONS, "src/lib/a.ts")).toBe(5);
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

  it("leaves a guard the one-line sentence the rules index reads", () => {
    const header = "/**\n * Refuses a thing.\n *\n * More about it.\n *\n * @guard a\n */\n";
    expect(countComments(header, DECISIONS, "scripts/check-a.mjs")).toBe(1);
    expect(countComments(header, DECISIONS, "scripts/helper.mjs")).toBe(3);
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
