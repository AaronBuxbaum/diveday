
import { describe, expect, it } from "vitest";
import { analyzeSnapshot } from "./analyze.mjs";
import { flagsOf, page } from "./snapshot.fixtures.mjs";

describe("gaps", () => {
  const card = (i, y, h = 40) => [i, 0, { cls: "card", bg: true, x: 0, y, w: 300, h }];

  it("flags like siblings 16 then 24px apart", () => {
    const snapshot = page([
      [0, -1, { cls: "stack", disp: "flex", fd: "column", x: 0, y: 0, w: 300, h: 300 }],
      card(1, 0),
      card(2, 56),
      card(3, 120),
    ]);
    const [flag] = flagsOf(snapshot, "uneven-gaps");
    expect(flag.measure.gaps).toEqual([16, 24]);
  });

  it("leaves even gaps alone", () => {
    const snapshot = page([
      [0, -1, { cls: "stack", x: 0, y: 0, w: 300, h: 300 }],
      card(1, 0),
      card(2, 56),
      card(3, 112),
    ]);
    expect(flagsOf(snapshot, "uneven-gaps")).toEqual([]);
  });

  it("flags an empty child that doubles a gap between two cards", () => {
    const snapshot = page([
      [0, -1, { cls: "stack", disp: "flex", fd: "column", gapR: 16, x: 0, y: 0, w: 300, h: 300 }],
      card(1, 0),
      [2, 0, { cls: "empty", x: 0, y: 56, w: 300, h: 0 }],
      card(3, 72),
      card(4, 128),
    ]);
    const flags = flagsOf(snapshot, "phantom-gap");
    expect(flags.some((flag) => flag.measure.spanned === 32)).toBe(true);
  });

  it("flags an empty last item that adds a gap to a one-line column", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          cls: "summary",
          disp: "flex",
          fd: "column",
          jc: "center",
          gapR: 4,
          x: 0,
          y: 0,
          w: 300,
          h: 56,
        },
      ],
      [1, 0, { tag: "span", x: 0, y: 16, w: 200, h: 20, text: [[0, 16, 200, 20]] }],
      [2, 0, { tag: "span", cls: "desc", x: 0, y: 40, w: 300, h: 0 }],
    ]);
    const [flag] = flagsOf(snapshot, "phantom-gap");
    expect(flag.measure).toMatchObject({ gap: 4, position: "last" });
  });

  describe("in a spread row, whose free space takes the gap", () => {
    // `justify-content: space-between` (or around, evenly) shares out what
    // is left of the line after the gaps, so an empty item's gap comes out of
    // that share and nothing visible moves: the ready roster row's empty
    // badge slot, the Pager's placeholder, a footer's empty line (the bulk of
    // the audit's 78 dismissed `phantom-gap` flags).
    const spread = (jc, kids) =>
      page([
        [0, -1, { cls: "header", disp: "flex", jc, gapC: 12, x: 0, y: 0, w: 400, h: 44 }],
        ...kids,
      ]);
    const name = (i, x, w = 150) => [
      i,
      0,
      { tag: "span", cls: "name", x, y: 12, w, h: 20, text: [[x, 12, w, 20]] },
    ];
    const slot = (i, x) => [i, 0, { cls: "slot", x, y: 22, w: 0, h: 0 }];

    it("leaves an empty last slot alone", () => {
      const snapshot = spread("space-between", [name(1, 0), slot(2, 400)]);
      expect(flagsOf(snapshot, "phantom-gap")).toEqual([]);
    });

    it("leaves an empty first slot alone (the Pager's placeholder)", () => {
      const snapshot = spread("space-between", [
        slot(1, 0),
        name(2, 150, 100),
        [3, 0, { tag: "a", cls: "next", x: 340, y: 0, w: 60, h: 44, text: [[350, 12, 40, 20]] }],
      ]);
      expect(flagsOf(snapshot, "phantom-gap")).toEqual([]);
    });

    it("leaves an empty slot between the only two items alone", () => {
      for (const jc of ["space-between", "space-around", "space-evenly"]) {
        const snapshot = spread(jc, [name(1, 0), slot(2, 200), name(3, 250)]);
        expect(flagsOf(snapshot, "phantom-gap")).toEqual([]);
      }
    });

    it("still flags the slot when the line has no free space to take its gap", () => {
      const snapshot = spread("space-between", [name(1, 0, 388), slot(2, 400)]);
      const [flag] = flagsOf(snapshot, "phantom-gap");
      expect(flag.measure).toMatchObject({ gap: 12, position: "last" });
    });

    it("still flags a slot that doubles the spread's own spacing", () => {
      // Four items spread over the line sit (gap + share) apart; the empty
      // one leaves twice that between its neighbours, which does show.
      const snapshot = spread("space-between", [
        name(1, 0, 40),
        name(2, 100, 40),
        slot(3, 200),
        name(4, 260, 40),
        name(5, 360, 40),
      ]);
      const [flag] = flagsOf(snapshot, "phantom-gap");
      expect(flag.measure).toMatchObject({ spanned: 120, usual: 60 });
    });
  });

  it("leaves a column with nothing empty in it alone", () => {
    const snapshot = page([
      [0, -1, { cls: "stack", disp: "flex", fd: "column", gapR: 16, x: 0, y: 0, w: 300, h: 300 }],
      card(1, 0),
      card(2, 56),
    ]);
    expect(flagsOf(snapshot, "phantom-gap")).toEqual([]);
  });
});

describe("overflow", () => {
  it("flags a box that pushes the page sideways", () => {
    const snapshot = page([[0, -1, { cls: "wide", x: 0, y: 0, w: 500, h: 40 }]], {
      width: 390,
      scrollWidth: 500,
    });
    const [flag] = flagsOf(snapshot, "page-overflow");
    expect(flag.measure.scrollWidth).toBe(500);
  });

  it("leaves wide content inside a scroller alone", () => {
    const snapshot = page(
      [
        [
          0,
          -1,
          { cls: "scroller", clips: true, clipsX: true, ovx: "auto", x: 0, y: 0, w: 390, h: 40 },
        ],
        [1, 0, { cls: "wide", cp: 0, x: 0, y: 0, w: 500, h: 40 }],
      ],
      { width: 390, scrollWidth: 390 },
    );
    expect(flagsOf(snapshot, "page-overflow")).toEqual([]);
  });

  it("flags text running out of a painted box sideways", () => {
    const snapshot = page([
      [0, -1, { cls: "tag", bg: true, x: 0, y: 0, w: 60, h: 24, text: [[4, 2, 80, 20]] }],
    ]);
    const [flag] = flagsOf(snapshot, "text-spill");
    expect(flag.severity).toBe("S1");
  });

  it("leaves a tight-leading heading's font overhang alone", () => {
    const snapshot = page([
      [0, -1, { tag: "h1", lh: 44, fs: 40, x: 0, y: 0, w: 400, h: 44, text: [[0, -3, 300, 50]] }],
    ]);
    expect(flagsOf(snapshot, "text-spill")).toEqual([]);
  });

  it("flags text hard-clipped by overflow", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          cls: "clip",
          clips: true,
          clipsX: true,
          clipsY: true,
          ovx: "hidden",
          ovy: "hidden",
          x: 0,
          y: 0,
          w: 200,
          h: 20,
          sw: 200,
          sh: 40,
          cw: 200,
          ch: 20,
        },
      ],
      [
        1,
        0,
        {
          tag: "p",
          cp: 0,
          x: 0,
          y: 0,
          w: 200,
          h: 40,
          text: [
            [0, 0, 200, 20],
            [0, 20, 150, 20],
          ],
          label: "Two lines",
        },
      ],
    ]);
    expect(flagsOf(snapshot, "hard-clip")).toHaveLength(1);
  });

  it("flags a clipping box that holds its words directly, with no child element", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          cls: "clip",
          clips: true,
          clipsX: true,
          clipsY: true,
          ovx: "hidden",
          ovy: "hidden",
          x: 0,
          y: 0,
          w: 160,
          h: 20,
          sw: 160,
          sh: 48,
          cw: 160,
          ch: 20,
          text: [
            [0, 0, 160, 24],
            [0, 24, 90, 24],
          ],
          label: "Two lines",
        },
      ],
    ]);
    expect(flagsOf(snapshot, "hard-clip")).toHaveLength(1);
  });

  it("calls an ellipsis a truncation, not a clip", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          cls: "truncate",
          clips: true,
          clipsX: true,
          ovx: "hidden",
          to: "ellipsis",
          x: 0,
          y: 0,
          w: 100,
          h: 20,
          sw: 180,
          cw: 100,
          text: [[0, 0, 180, 20]],
          label: "A long name",
        },
      ],
    ]);
    expect(analyzeSnapshot(snapshot).map((flag) => flag.check)).toEqual(["truncated"]);
  });

  it("leaves a scroll container's overflow alone", () => {
    const snapshot = page([
      [
        0,
        -1,
        {
          cls: "scroll",
          clips: true,
          clipsX: true,
          clipsY: true,
          ovx: "auto",
          ovy: "auto",
          x: 0,
          y: 0,
          w: 200,
          h: 20,
          sw: 200,
          sh: 40,
          cw: 200,
          ch: 20,
        },
      ],
      [
        1,
        0,
        {
          tag: "p",
          cp: 0,
          x: 0,
          y: 0,
          w: 200,
          h: 40,
          text: [
            [0, 0, 200, 20],
            [0, 20, 150, 20],
          ],
        },
      ],
    ]);
    expect(flagsOf(snapshot, "hard-clip")).toEqual([]);
  });
});
