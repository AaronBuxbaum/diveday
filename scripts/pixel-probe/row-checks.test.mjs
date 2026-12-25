import { describe, expect, it } from "vitest";
import { flagsOf, page } from "./snapshot.fixtures.mjs";

describe("rows of controls", () => {
  const BTN = { tag: "button", interactive: true, focusable: true, bg: true, bgc: "rgb(0,0,0)" };

  it("flags a 48px button beside a 44px one", () => {
    const snapshot = page([
      [0, -1, { cls: "row", disp: "flex", x: 0, y: 0, w: 400, h: 48 }],
      [1, 0, { ...BTN, cls: "big", x: 0, y: 0, w: 100, h: 48 }],
      [2, 0, { ...BTN, cls: "small", x: 110, y: 2, w: 100, h: 44 }],
    ]);
    const [flag] = flagsOf(snapshot, "mismatched-controls");
    expect(flag.measure.heights).toEqual([48, 44]);
  });

  it("sees through a form that only wraps one of them", () => {
    const snapshot = page([
      [0, -1, { cls: "row", disp: "flex", x: 0, y: 0, w: 400, h: 48 }],
      [1, 0, { ...BTN, cls: "big", x: 0, y: 0, w: 100, h: 48 }],
      [2, 0, { tag: "form", x: 110, y: 2, w: 100, h: 44 }],
      [3, 2, { ...BTN, cls: "small", x: 110, y: 2, w: 100, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "mismatched-controls")).toHaveLength(1);
  });

  it("leaves two 44px buttons alone", () => {
    const snapshot = page([
      [0, -1, { cls: "row", disp: "flex", x: 0, y: 0, w: 400, h: 44 }],
      [1, 0, { ...BTN, cls: "a", x: 0, y: 0, w: 100, h: 44 }],
      [2, 0, { ...BTN, cls: "b", x: 110, y: 0, w: 100, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "mismatched-controls")).toEqual([]);
  });

  it("flags a title top-aligned against a taller button", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          cls: "header",
          disp: "flex",
          ai: "flex-start",
          jc: "space-between",
          x: 0,
          y: 0,
          w: 400,
          h: 44,
        },
      ],
      [
        1,
        0,
        {
          tag: "h2",
          cls: "title",
          x: 0,
          y: 0,
          w: 120,
          h: 24,
          lh: 24,
          text: [[0, 2, 120, 20]],
          asc: [16, 4],
        },
      ],
      [2, 0, { ...BTN, cls: "btn", x: 300, y: 0, w: 100, h: 44 }],
      [3, 2, { tag: "span", x: 320, y: 12, w: 60, h: 20, text: [[320, 12, 60, 20]], asc: [16, 4] }],
    ]);
    const [flag] = flagsOf(snapshot, "text-beside-control");
    expect(flag.measure.lineCentre).toBe(-10);
  });

  it("leaves a title centred on the button alone", () => {
    const snapshot = page([
      [0, -1, { cls: "header", disp: "flex", ai: "center", x: 0, y: 0, w: 400, h: 44 }],
      [
        1,
        0,
        {
          tag: "h2",
          cls: "title",
          x: 0,
          y: 10,
          w: 120,
          h: 24,
          text: [[0, 12, 120, 20]],
          asc: [16, 4],
        },
      ],
      [2, 0, { ...BTN, cls: "btn", x: 300, y: 0, w: 100, h: 44 }],
    ]);
    expect(flagsOf(snapshot, "text-beside-control")).toEqual([]);
  });

  it("leaves a caption stacked over its field alone, though the label box sits beside a button", () => {
    // The dive-site field guide at 640–1280 (20 flags, all dismissed): the
    // `<label>` wraps "Find a species" and the 48px input under it, so the
    // label's box runs beside the Add button while its words sit above the
    // row the input and button share. A caption is not text beside a control.
    const label = { tag: "label", cls: "font-medium text-sm", lh: 20, asc: [15, 5] };
    const field = { tag: "input", type: "text", cls: "field", interactive: true, focusable: true };
    const snapshot = page([
      [0, -1, { cls: "row", disp: "flex", ai: "flex-end", x: 300, y: 5407, w: 700, h: 72 }],
      [1, 0, { ...label, x: 300, y: 5407, w: 635.61, h: 72, text: [[300, 5407, 100, 20]] }],
      [2, 1, { ...field, bw: [1, 1, 1, 1], x: 300, y: 5431, w: 635.61, h: 48 }],
      [3, 0, { ...BTN, cls: "btn", x: 947.61, y: 5431, w: 52.39, h: 48 }],
      [4, 3, { tag: "span", x: 959, y: 5445, w: 28, h: 20, text: [[959, 5445, 28, 20]] }],
    ]);
    expect(flagsOf(snapshot, "text-beside-control")).toEqual([]);
  });

  it("leaves text sharing the button's baseline alone", () => {
    const snapshot = page([
      [0, -1, { cls: "header", disp: "flex", ai: "baseline", x: 0, y: 0, w: 400, h: 44 }],
      [
        1,
        0,
        {
          tag: "p",
          cls: "note",
          x: 0,
          y: 4,
          w: 120,
          h: 40,
          text: [
            [0, 8, 120, 20],
            [0, 28, 60, 20],
          ],
          asc: [16, 4],
        },
      ],
      [2, 0, { ...BTN, cls: "btn", x: 300, y: 0, w: 100, h: 44 }],
      [3, 2, { tag: "span", x: 320, y: 8, w: 60, h: 20, text: [[320, 8, 60, 20]], asc: [16, 4] }],
    ]);
    expect(flagsOf(snapshot, "text-beside-control")).toEqual([]);
  });
});
