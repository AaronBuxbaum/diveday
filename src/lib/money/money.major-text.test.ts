import { describe, expect, it } from "vitest";
import { minorToMajorText } from "./money";

describe("minorToMajorText", () => {
  it.each([
    [9500, "usd", "95"],
    [4550, "usd", "45.50"],
    [4505, "usd", "45.05"],
    [15500, "jpy", "15500"],
  ])("writes %i %s as %s", (minor, currency, text) => {
    expect(minorToMajorText(minor, currency)).toBe(text);
  });
});
