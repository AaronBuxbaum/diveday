import { describe, expect, it } from "vitest";

import { missingScreens, readMirrors } from "./check-mockup-mirrors.mjs";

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
