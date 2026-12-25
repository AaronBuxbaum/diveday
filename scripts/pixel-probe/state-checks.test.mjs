import { describe, expect, it } from "vitest";
import { analyzeStates, ringReach } from "./state-checks.mjs";

describe("states", () => {
  const meta = { i: 7, sig: "a.row", csig: "div.card", cls: "row", label: "Row" };
  const box = (k, rect, extra = {}) => ({
    k,
    rect,
    bg: "rgba(0, 0, 0, 0)",
    bgAlpha: 0,
    bgi: false,
    bc: "",
    bw: [0, 0, 0, 0],
    rad: [0, 0, 0, 0],
    shadow: "none",
    clips: false,
    container: null,
    text: null,
    ...extra,
  });
  const snap = (extra = {}) => ({
    matches: { hover: true, focus: true, focusVisible: true },
    ow: 200,
    oh: 44,
    rect: [0, 0, 200, 44],
    parentRect: [0, 0, 400, 200],
    sib: [[0, 50, 200, 44]],
    outline: { style: "none", width: 0, offset: 0, color: "", alpha: 0 },
    shadow: "none",
    color: "rgb(0, 0, 0)",
    deco: "none",
    rel: [box("self", [0, 0, 200, 44])],
    ...extra,
  });
  const ring = { style: "solid", width: 3, offset: 2, color: "rgb(0, 100, 255)", alpha: 1 };
  const checks = (flags) => flags.map((flag) => flag.check);

  it("flags a hover that resizes the element", () => {
    expect(checks(analyzeStates(meta, snap(), snap({ ow: 204, oh: 48 }), null))).toContain(
      "hover-shift",
    );
  });

  it("leaves a hover lift drawn with transform alone", () => {
    const lifted = snap({ rect: [0, -2, 200, 44] });
    expect(checks(analyzeStates(meta, snap(), lifted, null))).not.toContain("hover-shift");
  });

  it("flags focus that changes nothing a person can see", () => {
    expect(checks(analyzeStates(meta, snap(), null, snap()))).toEqual(["focus-invisible"]);
  });

  it("leaves the global ring alone", () => {
    expect(analyzeStates(meta, snap(), null, snap({ outline: ring }))).toEqual([]);
  });

  it("flags a 2px ring as the component drawn two ways", () => {
    const flags = analyzeStates(meta, snap(), null, snap({ outline: { ...ring, width: 2 } }));
    expect(checks(flags)).toEqual(["focus-ring-differs"]);
  });

  it("leaves the global ring's inset twin alone: 3px at -3px, globals.css's focus-ring-inset", () => {
    const inset = snap({ outline: { ...ring, offset: -3 } });
    expect(analyzeStates(meta, snap(), null, inset)).toEqual([]);
  });

  it("still flags an inset ring drawn at any other width or offset", () => {
    const hand = snap({ outline: { ...ring, width: 2, offset: -2 } });
    expect(checks(analyzeStates(meta, snap(), null, hand))).toEqual(["focus-ring-differs"]);
  });

  it("ignores a state the probe could not force", () => {
    const unforced = snap({ matches: { hover: false, focus: false, focusVisible: false } });
    expect(analyzeStates(meta, snap(), unforced, unforced)).toEqual([]);
  });

  const card = { rect: [0, 0, 400, 200], rad: [20, 20, 20, 20], bw: [1, 1, 1, 1] };

  it("flags a square hover fill flush in a rounded card that does not clip", () => {
    const hover = snap({
      rel: [
        box("self", [1, 1, 398, 44], {
          bg: "rgb(240,240,240)",
          bgAlpha: 1,
          container: { ...card, clips: false },
        }),
      ],
    });
    const rest = snap({
      rel: [box("self", [1, 1, 398, 44], { container: { ...card, clips: false } })],
    });
    expect(checks(analyzeStates(meta, rest, hover, null))).toContain("fill-corners");
  });

  it("leaves the same fill alone once the card clips it", () => {
    const hover = snap({
      rel: [
        box("self", [1, 1, 398, 44], {
          bg: "rgb(240,240,240)",
          bgAlpha: 1,
          container: { ...card, clips: true },
        }),
      ],
    });
    const rest = snap({
      rel: [box("self", [1, 1, 398, 44], { container: { ...card, clips: true } })],
    });
    expect(checks(analyzeStates(meta, rest, hover, null))).not.toContain("fill-corners");
  });

  it("flags a hover fill that touches its text, and leaves a padded one alone", () => {
    const rest = snap({ rel: [box("self", [0, 0, 200, 44])] });
    const tight = snap({
      rel: [
        box("self", [0, 0, 200, 44], {
          bg: "rgb(240,240,240)",
          bgAlpha: 1,
          text: [0, 12, 120, 20],
        }),
      ],
    });
    const roomy = snap({
      rel: [
        box("self", [0, 0, 200, 44], {
          bg: "rgb(240,240,240)",
          bgAlpha: 1,
          text: [12, 12, 120, 20],
        }),
      ],
    });
    expect(checks(analyzeStates(meta, rest, tight, null))).toContain("fill-tight");
    expect(checks(analyzeStates(meta, rest, roomy, null))).not.toContain("fill-tight");
  });

  it("reads a ring's reach from an outline or a ring shadow, never an inset one", () => {
    expect(ringReach({ outline: ring, shadow: "none" })).toBe(5);
    expect(ringReach({ outline: { ...ring, offset: -2, width: 2 }, shadow: "none" })).toBe(0);
    expect(
      ringReach({ outline: { style: "none" }, shadow: "rgb(0, 100, 255) 0px 0px 0px 2px" }),
    ).toBe(2);
    expect(
      ringReach({ outline: { style: "none" }, shadow: "rgb(0, 100, 255) 0px 0px 0px 2px inset" }),
    ).toBe(0);
  });
});
