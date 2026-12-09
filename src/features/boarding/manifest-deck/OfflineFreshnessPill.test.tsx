// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { freshnessInkClass, OfflineFreshnessPill } from "./OfflineFreshnessPill";

function pill(freshness: "current" | "aging" | "stale", className?: string) {
  const { container } = render(
    <OfflineFreshnessPill freshness={freshness} className={className}>
      Saved 2 hours ago
    </OfflineFreshnessPill>,
  );
  const span = container.firstElementChild;
  if (!span) throw new Error("the pill rendered nothing");
  return span;
}

describe("OfflineFreshnessPill", () => {
  it("tints each freshness its own hue, the ink under it matching", () => {
    expect(pill("current").className).toContain("text-success-strong");
    expect(pill("aging").className).toContain("text-warning-strong");
    expect(pill("stale").className).toContain("text-danger");
    expect(freshnessInkClass).toEqual({
      current: "text-success-strong",
      aging: "text-warning-strong",
      stale: "text-danger",
    });
  });

  it("adds a caller's class after one space, and no stray token without one", () => {
    expect(pill("current", "mt-2").className.endsWith(" text-success-strong mt-2")).toBe(true);
    const plain = pill("aging").className;
    expect(plain.endsWith("text-warning-strong")).toBe(true);
    expect(plain.split(" ")).not.toContain("undefined");
  });
});
