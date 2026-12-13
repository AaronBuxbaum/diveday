import { describe, expect, it } from "vitest";
import {
  MENU_NO_GUTTER,
  MENU_PANEL,
  MENU_TICK_GUTTER,
  type MenuRowTone,
  menuRowClass,
} from "./menu";
import { SEGMENT_CORNER, segmentedTrackClass } from "./segmented";

const tokens = (classes: string) => classes.split(/\s+/).filter(Boolean);
const TONES: MenuRowTone[] = ["quiet", "current", "armed", "danger"];

/**
 * **A menu row's corner is the panel's corner less the panel's inset**
 * (docs/design/pixel-craft.md, class 6). The rows reuse `SEGMENT_CORNER`
 * rather than a corner of their own, so the panel has to sit its rows exactly
 * as far in as a segmented track does. If either changes its border or
 * padding, this fails before the corner stops nesting.
 */
describe("the menu panel's inset", () => {
  it("is the segmented track's: the inset rung, one hairline, one p-1 step", () => {
    const panel = tokens(MENU_PANEL);
    const track = tokens(segmentedTrackClass);
    for (const list of [panel, track]) {
      expect(list).toContain("rounded-inset");
      expect(list.filter((token) => /^border(-\d+)?$/.test(token))).toEqual(["border"]);
      expect(list.filter((token) => /^p[xy]?-/.test(token))).toEqual(["p-1"]);
    }
  });
});

describe("menuRowClass", () => {
  it("gives every tone the derived corner, never the control rung", () => {
    for (const tone of TONES) {
      expect(tokens(menuRowClass(tone)), tone).toContain(SEGMENT_CORNER);
      expect(tokens(menuRowClass(tone)), tone).not.toContain("rounded-lg");
    }
  });

  it("starts every tone's words on the tick gutter, with no other horizontal padding", () => {
    for (const tone of TONES) {
      const classes = tokens(menuRowClass(tone));
      for (const token of tokens(MENU_TICK_GUTTER)) expect(classes, tone).toContain(token);
      const inline = classes.filter((token) => /^(p|px|pl|pr|ps|pe)-/.test(token));
      expect(inline.sort(), tone).toEqual(tokens(MENU_TICK_GUTTER).sort());
    }
  });

  it("drops the tick gutter for a menu of acts, keeping one even inset on both sides", () => {
    for (const tone of TONES) {
      const classes = tokens(menuRowClass(tone, { gutter: false }));
      expect(classes, tone).toContain(SEGMENT_CORNER);
      const inline = classes.filter((token) => /^(p|px|pl|pr|ps|pe)-/.test(token));
      expect(inline, tone).toEqual(tokens(MENU_NO_GUTTER));
    }
  });

  it("warns on an armed row with an inset ring and no border, so arming moves no words", () => {
    const armed = tokens(menuRowClass("armed"));
    expect(armed).toEqual(expect.arrayContaining(["ring-1", "ring-inset", "text-danger"]));
    expect(armed.filter((token) => /^border/.test(token))).toEqual([]);
  });
});
