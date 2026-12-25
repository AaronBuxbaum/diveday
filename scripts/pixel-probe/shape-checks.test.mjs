import { describe, expect, it } from "vitest";
import { ringCandidates } from "./ring-checks.mjs";
import { signatureOf } from "./signatures.mjs";
import { flagsOf, page } from "./snapshot.fixtures.mjs";

const CARD = {
  cls: "rounded-panel border bg-surface overflow-hidden",
  bg: true,
  bgc: "rgb(255, 255, 255)",
  bw: [1, 1, 1, 1],
  rad: [20, 20, 20, 20],
  clips: true,
  clipsX: true,
  clipsY: true,
  ovx: "hidden",
  ovy: "hidden",
};

describe("focus ring clipped", () => {
  const row = { tag: "a", cls: "row", focusable: true, interactive: true, label: "Team" };

  it("flags a full-width row whose ring the card's overflow cuts", () => {
    const snapshot = page([
      [0, -1, { ...CARD, x: 16, y: 100, w: 400, h: 200 }],
      [1, 0, { ...row, cp: 0, x: 17, y: 101, w: 398, h: 56 }],
    ]);
    const [flag] = flagsOf(snapshot, "focus-ring-clipped");
    expect(flag.measure.sides).toMatchObject({ left: 5, right: 5, top: 5 });
    expect(flag.csig).toBe(signatureOf(snapshot.elements[0]));
  });

  it("leaves an option no keyboard focuses alone, and never forces focus on it", () => {
    // The command palette's results, 82 dismissed flags: `tabindex="-1"`
    // options under an input that keeps focus and moves
    // `aria-activedescendant`, flush in a scrolling listbox. Forced into
    // `:focus-visible` their ring is cut, but no keyboard ever puts it there.
    const listbox = {
      role: "listbox",
      cls: "max-h-[58vh] overflow-y-auto py-2",
      clips: true,
      clipsX: true,
      clipsY: true,
      ovx: "auto",
      ovy: "auto",
    };
    const option = {
      tag: "button",
      role: "option",
      cls: "option",
      focusable: true,
      interactive: true,
    };
    const snapshot = page([
      [0, -1, { ...listbox, x: 16, y: 100, w: 400, h: 300 }],
      [1, 0, { ...option, ti: -1, cp: 0, x: 16, y: 108, w: 400, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "focus-ring-clipped")).toEqual([]);
    expect(ringCandidates(snapshot)).toEqual([]);
    // The same button in the tab order is judged like any other.
    snapshot.elements[1].ti = 0;
    expect(flagsOf(snapshot, "focus-ring-clipped")).toHaveLength(1);
    expect(ringCandidates(snapshot)).toEqual([1]);
  });

  it("leaves a row the card pads away from its edge, with a nested radius, alone", () => {
    const snapshot = page([
      [0, -1, { ...CARD, x: 16, y: 100, w: 400, h: 200, pad: [8, 8, 8, 8] }],
      [1, 0, { ...row, cp: 0, x: 25, y: 109, w: 382, h: 56, rad: [12, 12, 12, 12] }],
    ]);
    expect(flagsOf(snapshot, "focus-ring-clipped")).toEqual([]);
  });

  it("leaves a chip scrolled out of its row alone — that box is hidden, not its ring", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          cls: "chips overflow-x-auto",
          clips: true,
          clipsX: true,
          clipsY: true,
          ovx: "auto",
          ovy: "hidden",
          x: 0,
          y: 0,
          w: 390,
          h: 60,
          pad: [8, 0, 8, 0],
        },
      ],
      [1, 0, { ...row, cp: 0, x: 380, y: 8, w: 80, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "focus-ring-clipped")).toEqual([]);
  });

  it("flags chips whose row has no vertical room for the ring", () => {
    const snapshot = page(
      [
        [
          0,
          -1,
          {
            cls: "chips overflow-x-auto",
            clips: true,
            clipsX: true,
            clipsY: true,
            ovx: "auto",
            ovy: "hidden",
            x: 16,
            y: 0,
            w: 358,
            h: 44,
          },
        ],
        [1, 0, { ...row, cp: 0, x: 24, y: 0, w: 80, h: 44 }],
      ],
      { width: 390 },
    );
    const [flag] = flagsOf(snapshot, "focus-ring-clipped");
    expect(flag.measure.sides).toMatchObject({ top: 5, bottom: 5 });
  });

  it("trusts a measured inset ring over the global one", () => {
    const snapshot = page([
      [0, -1, { ...CARD, x: 16, y: 100, w: 400, h: 200 }],
      [1, 0, { ...row, cp: 0, x: 17, y: 101, w: 398, h: 56 }],
    ]);
    expect(flagsOf(snapshot, "focus-ring-clipped", { rings: new Map([[1, 0]]) })).toEqual([]);
  });

  it("calls a pixel shaved at the screen's own edge polish, not a defect", () => {
    const snapshot = page([[0, -1, { ...row, x: 4, y: 100, w: 382, h: 60 }]], { width: 390 });
    const [flag] = flagsOf(snapshot, "focus-ring-clipped");
    expect(flag.severity).toBe("S3");
    expect(flag.measure.by).toBe("viewport");
  });

  it("finds a ring cut only by a rounded corner", () => {
    const snapshot = page([
      [0, -1, { ...CARD, x: 0, y: 0, w: 400, h: 400, rad: [40, 40, 40, 40], pad: [6, 6, 6, 6] }],
      [1, 0, { ...row, cp: 0, x: 7, y: 7, w: 100, h: 44 }],
    ]);
    const [flag] = flagsOf(snapshot, "focus-ring-clipped");
    expect(flag.measure.corners).toContain("tl");
  });
});

describe("nested corners", () => {
  const TRACK = {
    cls: "track",
    bg: true,
    bgc: "rgb(240, 240, 240)",
    bw: [1, 1, 1, 1],
    rad: [12, 12, 12, 12],
  };
  const PILL = { cls: "pill", bg: true, bgc: "rgb(255, 255, 255)", shadow: true };

  it("flags a 12px pill sitting 5px inside a 12px track (it nests at 7)", () => {
    const snapshot = page([
      [0, -1, { ...TRACK, x: 0, y: 0, w: 200, h: 54 }],
      [
        1,
        0,
        {
          ...PILL,
          pos: "absolute",
          ariaHidden: true,
          rad: [12, 12, 12, 12],
          x: 5,
          y: 5,
          w: 90,
          h: 44,
        },
      ],
    ]);
    const [flag] = flagsOf(snapshot, "nested-corners");
    expect(flag.measure.expected).toBe(7);
  });

  it("leaves a 7px pill in the same track alone", () => {
    const snapshot = page([
      [0, -1, { ...TRACK, x: 0, y: 0, w: 200, h: 54 }],
      [1, 0, { ...PILL, rad: [7, 7, 7, 7], x: 5, y: 5, w: 90, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "nested-corners")).toEqual([]);
  });

  it("leaves a square row flush inside a clipping card alone — the clip rounds it", () => {
    const snapshot = page([
      [0, -1, { ...CARD, x: 0, y: 0, w: 400, h: 200 }],
      [1, 0, { cls: "row", bg: true, bgc: "rgb(250, 250, 250)", x: 1, y: 1, w: 398, h: 56 }],
    ]);
    expect(flagsOf(snapshot, "nested-corners")).toEqual([]);
  });

  it("leaves a lone border-t rule alone — it paints no corner", () => {
    const snapshot = page([
      [0, -1, { ...CARD, clips: false, clipsX: false, clipsY: false, x: 0, y: 0, w: 400, h: 200 }],
      [1, 0, { cls: "foot border-t", bw: [1, 0, 0, 0], x: 1, y: 150, w: 398, h: 47 }],
    ]);
    expect(flagsOf(snapshot, "nested-corners")).toEqual([]);
  });

  it("leaves a box far from any corner alone", () => {
    const snapshot = page([
      [0, -1, { ...TRACK, x: 0, y: 0, w: 400, h: 200 }],
      [1, 0, { ...PILL, rad: [12, 12, 12, 12], x: 24, y: 24, w: 90, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "nested-corners")).toEqual([]);
  });
});

describe("off centre", () => {
  const BUTTON = {
    tag: "button",
    cls: "btn",
    interactive: true,
    focusable: true,
    disp: "flex",
    jc: "center",
    ai: "center",
    bg: true,
    bgc: "rgb(0, 100, 200)",
    x: 0,
    y: 0,
    w: 120,
    h: 44,
  };

  it("flags content pushed off centre by lopsided padding on a painted button", () => {
    const snapshot = page([
      [0, -1, { ...BUTTON, pad: [0, 16, 0, 12] }],
      // Centred in the 92px content box (12–104): 33–83, so 33px of room on
      // the left of the painted box against 37 on the right.
      [1, 0, { tag: "span", disp: "block", x: 33, y: 12, w: 50, h: 20, text: [[33, 12, 50, 20]] }],
    ]);
    const [flag] = flagsOf(snapshot, "off-centre");
    expect(flag.measure.x).toBe(-2);
    expect(flag.severity).toBe("S2");
  });

  it("leaves a symmetric button alone", () => {
    const snapshot = page([
      [0, -1, { ...BUTTON, pad: [0, 14, 0, 14] }],
      [1, 0, { tag: "span", x: 35, y: 12, w: 50, h: 20, text: [[35, 12, 50, 20]] }],
    ]);
    expect(flagsOf(snapshot, "off-centre")).toEqual([]);
  });

  it("leaves an invisible wrapper's lopsided padding alone — nobody sees its edge", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          ...BUTTON,
          tag: "div",
          interactive: false,
          focusable: false,
          bg: false,
          pad: [0, 16, 0, 12],
        },
      ],
      [1, 0, { tag: "span", x: 33, y: 12, w: 50, h: 20, text: [[33, 12, 50, 20]] }],
    ]);
    expect(flagsOf(snapshot, "off-centre")).toEqual([]);
  });

  it("leaves a band painted the page's own colour alone", () => {
    const snapshot = page([
      [0, -1, { ...BUTTON, tag: "li", bgc: "rgb(245, 245, 247)", pad: [8, 0, 12, 0], h: 60 }],
      [1, 0, { tag: "span", x: 35, y: 18, w: 50, h: 20, text: [[35, 18, 50, 20]] }],
    ]);
    expect(flagsOf(snapshot, "off-centre")).toEqual([]);
  });

  it("leaves wrapped, start-aligned text alone", () => {
    const snapshot = page([
      [0, -1, { ...BUTTON, w: 200, h: 64, pad: [0, 12, 0, 12] }],
      [
        1,
        0,
        {
          tag: "span",
          x: 12,
          y: 8,
          w: 120,
          h: 48,
          text: [
            [12, 8, 120, 24],
            [12, 32, 90, 24],
          ],
        },
      ],
    ]);
    expect(flagsOf(snapshot, "off-centre")).toEqual([]);
  });

  it("skips a box with in-flow pseudo content it cannot measure", () => {
    const snapshot = page([
      [0, -1, { ...BUTTON, pad: [0, 16, 0, 12], pseudo: "before" }],
      [1, 0, { tag: "span", x: 33, y: 12, w: 50, h: 20, text: [[33, 12, 50, 20]] }],
    ]);
    expect(flagsOf(snapshot, "off-centre")).toEqual([]);
  });
});

describe("three-part rows", () => {
  const ROW = { cls: "pager", disp: "flex", jc: "space-between", x: 0, y: 0, w: 400, h: 44 };

  it("flags a position readout pushed aside by an empty placeholder", () => {
    const snapshot = page([
      [0, -1, ROW],
      [1, 0, { tag: "span", x: 0, y: 22, w: 0, h: 0 }],
      [2, 0, { tag: "p", cls: "pos", x: 130, y: 12, w: 80, h: 20, text: [[130, 12, 80, 20]] }],
      [3, 0, { tag: "a", cls: "next", x: 300, y: 0, w: 100, h: 44 }],
    ]);
    const [flag] = flagsOf(snapshot, "three-part-row");
    expect(flag.measure.placeholder).toBe(true);
  });

  it("leaves a balanced row alone", () => {
    const snapshot = page([
      [0, -1, ROW],
      [1, 0, { tag: "a", cls: "prev", x: 0, y: 0, w: 100, h: 44 }],
      [2, 0, { tag: "p", cls: "pos", x: 160, y: 12, w: 80, h: 20, text: [[160, 12, 80, 20]] }],
      [3, 0, { tag: "a", cls: "next", x: 300, y: 0, w: 100, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "three-part-row")).toEqual([]);
  });
});
