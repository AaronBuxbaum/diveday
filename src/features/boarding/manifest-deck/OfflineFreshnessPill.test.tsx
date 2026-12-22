// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { freshnessInkClass, OfflineFreshnessPill } from "./OfflineFreshnessPill";

function pill(freshness: "current" | "aging" | "stale") {
  const { container } = render(
    <OfflineFreshnessPill freshness={freshness}>Saved 2 hours ago</OfflineFreshnessPill>,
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
});
