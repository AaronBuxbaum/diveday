import { describe, expect, it } from "vitest";
import { MAX_SITE_LANDMARKS, parseDiveSiteLandmarks } from "./dive-site-landmarks";

describe("dive-site landmarks", () => {
  it("keeps the shop's own words about each landmark", () => {
    const landmarks = parseDiveSiteLandmarks([
      {
        name: "Molasses Reef Light",
        kind: "navigationMark",
        note: "The easiest above-water reference on the whole reef.",
      },
    ]);

    expect(landmarks).toEqual([
      {
        name: "Molasses Reef Light",
        kind: "navigationMark",
        note: "The easiest above-water reference on the whole reef.",
      },
    ]);
  });

  it("parses the JSON string the site form posts", () => {
    const landmarks = parseDiveSiteLandmarks('[{"name":"Bow section","kind":"wreckFeature"}]');
    expect(landmarks).toEqual([{ name: "Bow section", kind: "wreckFeature", note: "" }]);
  });

  it("falls back to a point of interest rather than trusting an unknown kind", () => {
    const [landmark] = parseDiveSiteLandmarks([{ name: "Swim-through", kind: "haunted" }]);
    expect(landmark?.kind).toBe("pointOfInterest");
  });

  it("drops entries with no name, and anything past the cap", () => {
    expect(
      parseDiveSiteLandmarks([{ note: "orphan" }, { name: "  " }, "Bare name", 7, null]),
    ).toEqual([]);
    const many = Array.from({ length: MAX_SITE_LANDMARKS + 5 }, (_, index) => ({
      name: `Mark ${index}`,
    }));
    expect(parseDiveSiteLandmarks(many)).toHaveLength(MAX_SITE_LANDMARKS);
  });

  it("never throws on unusable input", () => {
    expect(parseDiveSiteLandmarks("not json")).toEqual([]);
    expect(parseDiveSiteLandmarks(undefined)).toEqual([]);
    expect(parseDiveSiteLandmarks({ name: "not a list" })).toEqual([]);
  });

  it("keeps a photo only from our own storage or a root-relative path", () => {
    const [kept, remote, protocolRelative] = parseDiveSiteLandmarks([
      { name: "Light", photoUrl: "/dive-sites/light.jpg" },
      { name: "Anchor", photoUrl: "https://tracker.example/anchor.jpg" },
      { name: "Winch", photoUrl: "//tracker.example/winch.jpg" },
    ]);
    expect(kept?.photoUrl).toBe("/dive-sites/light.jpg");
    expect(remote).not.toHaveProperty("photoUrl");
    expect(protocolRelative).not.toHaveProperty("photoUrl");
  });
});
