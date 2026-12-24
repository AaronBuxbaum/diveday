import { describe, expect, it } from "vitest";
import { effectLines, isProductCode, judgeEffects } from "./check-effects.mjs";

const judge = (...lines) => judgeEffects("src/app/a/page.tsx", lines.join("\n"));
const tag = "// effect-ok: over the limit when the rule was set";

describe("what counts as an effect or a timer", () => {
  it("counts effect hooks and timers", () => {
    const source = [
      "useEffect(() => {}, []);",
      "React.useLayoutEffect(() => {});",
      "const id = setTimeout(tick, 100);",
      "window.setInterval (tick, 100);",
      "requestAnimationFrame(paint);",
      "requestIdleCallback(warm);",
    ].join("\n");
    expect(effectLines(source)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("leaves an import, a comment, clearTimeout and a hook that only ends in the name alone", () => {
    const source = [
      'import { useEffect } from "react";',
      "// useEffect(() => {}) is what this replaced",
      "clearTimeout(id);",
      "useTripEffect();",
    ].join("\n");
    expect(effectLines(source)).toEqual([]);
  });

  it("sees a call written after a comment on its line", () => {
    expect(effectLines("/* once */ useEffect(() => {}, []);")).toEqual([1]);
    expect(effectLines(" */ useEffect(() => {}, []);")).toEqual([1]);
    expect(effectLines("/* useEffect(() => {}) */")).toEqual([]);
  });

  it("holds pages and features, not shared hooks or tests", () => {
    expect(isProductCode("src/app/shop/[shopSlug]/trips/page.tsx")).toBe(true);
    expect(isProductCode("src/features/trips/roster.tsx")).toBe(true);
    expect(isProductCode("src/features/trips/roster.test.tsx")).toBe(false);
    expect(isProductCode("src/components/use-autosave.ts")).toBe(false);
    expect(isProductCode("src/lib/time/use-now.ts")).toBe(false);
  });
});

describe("what a change may do", () => {
  it("refuses an untagged call, naming where it goes", () => {
    expect(judge("useEffect(() => {});").join()).toMatch(
      /page\.tsx:1: .*named hook under src\/components or src\/lib/,
    );
  });

  it("passes a tagged call", () => {
    expect(judge(tag, "useEffect(() => {});")).toEqual([]);
  });

  it("refuses a tag whose call is gone", () => {
    expect(judge(tag, "const a = 1;").join()).toMatch(/nothing to excuse/);
  });
});
