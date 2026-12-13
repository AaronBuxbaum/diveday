import { describe, expect, it } from "vitest";
import { BANNER_TITLE_CLASS, DISPLAY_TITLE_CLASS, SUB_TITLE_CLASS } from "./typography";

describe("the reading ramp's wrap rules", () => {
  it("never leaves a sub-title's last word alone on its line", () => {
    // "Sizes" sat alone under a product-page h3 at 390 (K-132): the two rungs
    // above balance their wrap, and this one had no rule at all. `pretty` and
    // not `balance`: a sub-title often runs to three lines in a narrow grid
    // cell, where balancing would pull every line short.
    expect(SUB_TITLE_CLASS.split(" ")).toContain("text-pretty");
    expect(DISPLAY_TITLE_CLASS.split(" ")).toContain("text-balance");
    expect(BANNER_TITLE_CLASS.split(" ")).toContain("text-balance");
  });
});
