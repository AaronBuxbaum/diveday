import { describe, expect, it } from "vitest";
import { STAFF_PAGE_WIDTHS } from "../_components/staff-page";
import { settingsPaneClass } from "./_components/settings-pane";

describe("the settings pane", () => {
  it("pads every pane alike, at reading width, and starts it on the rail's edge from lg", () => {
    const tokens = settingsPaneClass().split(" ");
    for (const token of ["mx-auto", "w-full", "flex-1", "px-4", "py-8", "sm:px-6", "sm:py-10"]) {
      expect(tokens).toContain(token);
    }
    expect(tokens).toContain(STAFF_PAGE_WIDTHS.reading);
    expect(tokens).toContain("lg:[:not(:first-child)>&]:mx-0");
  });
});
