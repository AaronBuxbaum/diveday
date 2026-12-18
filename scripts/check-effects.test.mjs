import { describe, expect, it } from "vitest";
import { compareEffects, countEffects, isProductCode } from "./check-effects.mjs";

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
    expect(countEffects(source)).toBe(6);
  });

  it("leaves an import, clearTimeout and a hook that only ends in the name alone", () => {
    const source = [
      'import { useEffect } from "react";',
      "clearTimeout(id);",
      "useTripEffect();",
    ].join("\n");
    expect(countEffects(source)).toBe(0);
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
  it("refuses a file that gains a call, naming where it goes", () => {
    const violations = compareEffects({ "src/app/a/page.tsx": 2 }, { "src/app/a/page.tsx": 1 });
    expect(violations.join("\n")).toMatch(
      /src\/app\/a\/page\.tsx: 2 effect or timer calls, 1 more than the 1 banked/,
    );
    expect(violations.join("\n")).toMatch(/named hook under src\/components or src\/lib/);
  });

  it("refuses a new file with a call, even one that carries a split", () => {
    expect(compareEffects({ "src/app/a/panel.tsx": 2 }, { "src/app/a/page.tsx": 3 }).join("\n")).toMatch(
      /src\/app\/a\/panel\.tsx: 2 effect or timer calls in a file with none banked/,
    );
  });

  it("lets a file fall or hold", () => {
    expect(
      compareEffects(
        { "src/app/a/page.tsx": 1, "src/app/a/b.tsx": 2 },
        { "src/app/a/page.tsx": 3, "src/app/a/b.tsx": 2 },
      ),
    ).toEqual([]);
  });
});
