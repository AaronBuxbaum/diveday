import { describe, expect, it } from "vitest";
import { excuseKinds, isHeld, judgeExcuses } from "./check-excuses.mjs";

const DECISION = "H-20260815-no-legacy";
const readDecision = (id) => (id === DECISION ? "Allowed: one `length-ok` on that page." : "");
const kinds = (lines, file = "src/lib/a.ts") => excuseKinds(lines.join("\n"), file, readDecision);
const count = (...args) => kinds(...args).length;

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
        "// oxlint-disable-next-line typescript/no-unsafe-call",
      ]),
    ).toBe(13);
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

  it("lets through only the excuse the named decision itself names", () => {
    expect(count([`// length-ok: ${DECISION} keeps this whole`])).toBe(0);
    expect(count([`// effect-ok: ${DECISION} keeps this whole`])).toBe(1);
    expect(count(["// length-ok: H-20260925-many-colour-schemes-check keeps this whole"])).toBe(1);
  });

  it("tells one lint rule's ignore from another's", () => {
    expect(
      kinds([
        "// biome-ignore lint/performance/noImgElement: a blob",
        "// biome-ignore lint/a11y/useAltText: decorative",
        "// diveday:allow-e2e-hygiene sleep: no signal",
      ]),
    ).toEqual([
      "biome-ignore lint/performance/noImgElement",
      "biome-ignore lint/a11y/useAltText",
      "diveday:allow-e2e-hygiene",
    ]);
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
  const change = (file, before, after, added = false) => ({ file, before, after, added });

  it("refuses one more excuse, and says who can allow it", () => {
    const [problem] = judgeExcuses([change("src/a.ts", ["effect-ok"], ["effect-ok", "effect-ok"])]);
    expect(problem).toMatch(/src\/a\.ts: 2 `effect-ok` excuses, 1 more than before/);
    expect(problem).toMatch(/ask Aaron/);
  });

  it("does not let one kind of excuse pay for another", () => {
    const problems = judgeExcuses([
      change("src/a.ts", ["mutation-ok", "mutation-ok"], ["@ts-ignore"]),
    ]);
    expect(problems[0]).toMatch(/`@ts-ignore`/);
  });

  it("lets a move carry its excuses along and a removal pass", () => {
    expect(
      judgeExcuses([
        change("src/a.ts", ["length-ok", "effect-ok"], []),
        change("src/b.ts", [], ["length-ok"], true),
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
