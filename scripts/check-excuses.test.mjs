import { describe, expect, it } from "vitest";
import { compareExcuses, countExcuses, isHeld } from "./check-excuses.mjs";

const DECISIONS = new Set(["20260815-no-legacy"]);
const count = (lines, file = "src/lib/a.ts") => countExcuses(lines.join("\n"), file, DECISIONS);

describe("what counts as an excuse", () => {
  it("counts every tool's way of switching a rule off", () => {
    expect(
      count([
        "// effect-ok: the browser owns this",
        "x(); // mutation-ok: cannot matter",
        "{/* copy-type-ok: there when the rule was set */}",
        "// biome-ignore lint/suspicious/noExplicitAny: the vendor type is wrong",
        "/* biome-ignore-all lint/a11y: later */",
        "// @ts-ignore",
        "// @ts-expect-error the vendor type is wrong",
        "// @ts-nocheck",
        "// diveday:allow-update-lock: it deletes the row",
        "// i18n-exempt: a brand name",
        "/* v8 ignore next */",
        "// eslint-disable-next-line",
      ]),
    ).toBe(12);
  });

  it("leaves prose, strings, the end of a range and a fact the sweep checks alone", () => {
    expect(
      count([
        "// the effect-ok tags are gone",
        'const note = "biome-ignore";',
        "// biome-ignore-end lint/a11y: done",
        "// no-shop-ok: runs for every shop",
      ]),
    ).toBe(0);
  });

  it("lets through an excuse whose line names a decision that exists, and no other", () => {
    expect(count(["// length-ok: H-20260815-no-legacy keeps this whole"])).toBe(0);
    expect(count(["// length-ok: H-20990101-made-up keeps this whole"])).toBe(1);
  });

  it("reads @ts-expect-error in a test as an assertion, and @ts-ignore there as an excuse", () => {
    const file = "src/lib/a.test.ts";
    expect(count(["// @ts-expect-error a bare string is refused"], file)).toBe(0);
    expect(count(["// @ts-ignore"], file)).toBe(1);
  });

  it("reads a workflow's comments", () => {
    expect(count(["# file-length-ok: one job", "run: x # fine"], ".github/workflows/ci.yml")).toBe(
      1,
    );
  });
});

describe("what a change may do", () => {
  it("refuses one more excuse, and says who can allow it", () => {
    const [problem] = compareExcuses([{ file: "src/a.ts", before: 1, after: 2, added: false }]);
    expect(problem).toMatch(/src\/a\.ts: 2 excuses from a rule, 1 more than before/);
    expect(problem).toMatch(/ask Aaron/);
  });

  it("lets a move carry its excuses along and a removal pass", () => {
    expect(
      compareExcuses([
        { file: "src/a.ts", before: 3, after: 0, added: false },
        { file: "src/b.ts", before: 0, after: 2, added: true },
      ]),
    ).toEqual([]);
  });

  it("holds code and stylesheets, not the tests that quote excuses", () => {
    expect(isHeld("src/app/globals.css")).toBe(true);
    expect(isHeld("src/lib/a.test.ts")).toBe(true);
    expect(isHeld("scripts/check-excuses.test.mjs")).toBe(false);
    expect(isHeld("docs/engineering/testing.md")).toBe(false);
  });
});
