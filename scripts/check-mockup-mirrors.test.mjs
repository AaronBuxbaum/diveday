import { describe, expect, it } from "vitest";

import {
  allMirrors,
  drawingsToCompare,
  missingScreens,
  readMirrors,
} from "./check-mockup-mirrors.mjs";

const SOURCE = `
/**
 * **A drawing.**
 *
 * @mirrors src/a/Real.tsx
 * @mirrors src/b/Other.tsx
 */
export function OneFallback() {}

/** No mirrors here. */
export function PlainFallback() {}

/**
 * @mirrors src/a/Real.tsx
 */
export function TwoFallback() {}
`;

describe("which drawings name which screens", () => {
  it("ties each @mirrors line to the function under its docblock", () => {
    expect(readMirrors(SOURCE)).toEqual([
      { path: "src/a/Real.tsx", mock: "OneFallback" },
      { path: "src/b/Other.tsx", mock: "OneFallback" },
      { path: "src/a/Real.tsx", mock: "TwoFallback" },
    ]);
  });
});

describe("a screen that changed", () => {
  it("names each drawing to compare once, with the screens it copies", () => {
    const changed = ["src/a/Real.tsx", "src/b/Other.tsx", "src/c/Unrelated.tsx"];
    expect(drawingsToCompare(readMirrors(SOURCE), changed)).toEqual([
      "The marketing drawing OneFallback copies a screen that changed: src/a/Real.tsx, src/b/Other.tsx. Compare the two if the screen looks different.",
      "The marketing drawing TwoFallback copies a screen that changed: src/a/Real.tsx. Compare the two if the screen looks different.",
    ]);
    expect(drawingsToCompare(readMirrors(SOURCE), ["src/c/Unrelated.tsx"])).toEqual([]);
  });

  it("finds the drawings this repository ships", () => {
    expect(allMirrors().length).toBeGreaterThan(0);
  });
});

describe("a screen that is gone", () => {
  it("is quiet when every mirrored path exists", () => {
    expect(missingScreens(readMirrors(SOURCE), () => true)).toEqual([]);
  });

  it("names the path and every drawing that mirrors it", () => {
    expect(missingScreens(readMirrors(SOURCE), (file) => file !== "src/a/Real.tsx")).toEqual([
      "src/a/Real.tsx: does not exist, but OneFallback, TwoFallback draw it. Rename the path or retire the drawing.",
    ]);
  });
});
