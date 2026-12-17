import { describe, expect, it } from "vitest";
import { SEGMENT_CORNER, SEGMENT_RAISED, segmentClass, segmentedTrackClass } from "./segmented";

const tokens = (classes: string) => classes.split(/\s+/).filter(Boolean);

/**
 * **A segment's corner is the track's corner less the track's inset**
 * (docs/design/pixel-craft.md, class 6). The pixel probe measured every
 * segmented track in the suite with a 12px segment 5px inside a 12px corner,
 * where a concentric curve is 7px: 73 `nested-corners` flags on the sliding
 * pill and 57 `fill-corners` flags on the options' hover fill, across 42
 * captures. A 12px curve that close to a 12px one does not run parallel to it
 * — the sunken band between them is 5px along the sides and fattens toward
 * the corner, so the pill reads as a separate rounded tile dropped on the
 * track rather than a part of it.
 *
 * This pins the *derivation*: the corner is spelled from the same tokens the
 * track's border and padding are, so a track that changes its padding fails
 * here until its segments are re-derived. The `segment-corner` contract in
 * `scripts/check-stylesheet.mjs` pins the number the docs quote.
 */
describe("the segment's corner", () => {
  it("subtracts exactly the track's own border and padding from the track's radius", () => {
    const track = tokens(segmentedTrackClass);
    expect(track, "the track wears the inset rung").toContain("rounded-inset");
    // One hairline and one step of padding: that is the inset the corner
    // subtracts. A second step (`p-1.5`, `p-2`) or a thicker border changes
    // the geometry, and this list is where that shows up first.
    expect(track.filter((token) => /^border(-\d+)?$/.test(token))).toEqual(["border"]);
    expect(track.filter((token) => /^p-/.test(token))).toEqual(["p-1"]);
    expect(SEGMENT_CORNER).toBe("rounded-[calc(var(--radius-inset)-var(--spacing)-1px)]");
  });

  it("is on every segment, selected or not, and never the control rung", () => {
    for (const selected of [true, false]) {
      for (const raised of [true, false]) {
        const classes = tokens(segmentClass({ selected, raised }));
        expect(classes, `selected=${selected} raised=${raised}`).toContain(SEGMENT_CORNER);
        expect(classes, `selected=${selected} raised=${raised}`).not.toContain("rounded-lg");
      }
    }
  });
});

describe("segmentClass", () => {
  it("raises the selected segment with the one pill look, in the primary ink", () => {
    const classes = tokens(segmentClass({ selected: true }));
    expect(classes).toContain("text-primary");
    for (const token of tokens(SEGMENT_RAISED)) expect(classes).toContain(token);
  });

  it("leaves the fill to a separate pill when asked, keeping the selected ink", () => {
    // `SegmentedControl` draws the fill on a sliding element once it has
    // measured; the option underneath keeps its ink and drops its own fill.
    const classes = tokens(segmentClass({ selected: true, raised: false }));
    expect(classes).toContain("text-primary");
    expect(classes).not.toContain("shadow-sm");
    expect(classes).not.toContain("bg-surface");
  });

  it("gives an unselected segment a hover fill in the same corner, and no pill", () => {
    const classes = tokens(segmentClass({ selected: false }));
    expect(classes).toEqual(expect.arrayContaining(["text-muted", "hover:bg-surface"]));
    expect(classes).not.toContain("shadow-sm");
  });

  it("never changes weight on selection, so choosing reflows nothing", () => {
    for (const selected of [true, false]) {
      expect(tokens(segmentClass({ selected }))).toContain("font-semibold");
    }
  });
});
