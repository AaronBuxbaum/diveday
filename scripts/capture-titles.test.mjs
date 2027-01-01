import { describe, expect, it } from "vitest";
import { captureGrep, captureMs } from "./capture-titles.mjs";

describe("the light-mode run of a list of capture titles", () => {
  it("builds a -g that runs the titles in light mode and never under a dark describe", () => {
    expect(captureGrep([])).toBeNull();
    const grep = new RegExp(
      captureGrep(["the landing page renders true to the design (${scheme})", "a.b"]) ?? "",
    );
    expect(
      grep.test(
        "visual.spec.ts light mode public the landing page renders true to the design (light)",
      ),
    ).toBe(true);
    expect(
      grep.test(
        "visual.spec.ts dark mode public the landing page renders true to the design (dark)",
      ),
    ).toBe(false);
    expect(grep.test("visual.spec.ts light mode public a.b")).toBe(true);
    expect(grep.test("visual.spec.ts light mode public axb")).toBe(false);
  });

  it("counts the recorded time of the light run only", () => {
    expect(captureMs(["the landing page renders true to the design (${scheme})"])).toBeGreaterThan(
      0,
    );
    expect(captureMs(["a title no record has met"])).toBe(0);
  });
});
