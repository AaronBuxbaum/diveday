import { describe, expect, it } from "vitest";
import { tripFlashParams } from "./trip-search-params";

describe("tripFlashParams", () => {
  it("keeps the open add band in the address, so a refresh mid-paste leaves it open (#5196)", () => {
    expect(tripFlashParams({ held: undefined, form: undefined })).not.toContain("add");
  });

  it("clears a notice once shown", () => {
    expect(tripFlashParams({ held: undefined, form: undefined })).toContain("notice");
  });

  it("keeps the form while a timing or meeting edit is held", () => {
    expect(tripFlashParams({ held: "1", form: "timing" })).not.toContain("form");
    expect(tripFlashParams({ held: "1", form: "price" })).toContain("form");
  });
});
