import { describe, expect, it } from "vitest";
import { RAIL_ROW_BOX, RAIL_ROW_CLASS, RAIL_ROW_CURRENT, RAIL_ROW_IDLE } from "./rail";

const classes = (value: string) => value.split(" ");

describe("the page rail's row", () => {
  it("puts a loading bar's box exactly where its row lands", () => {
    expect(classes(RAIL_ROW_CLASS)).toEqual(expect.arrayContaining(classes(RAIL_ROW_BOX)));
  });

  it("is at least a 44px target", () => {
    const step = Number(/(?:^| )min-h-(\d+)(?: |$)/.exec(RAIL_ROW_BOX)?.[1]);
    expect(step * 4).toBeGreaterThanOrEqual(44);
  });

  it("tells the current row from one on offer, and never with the accent", () => {
    expect(RAIL_ROW_CURRENT).not.toBe(RAIL_ROW_IDLE);
    expect(`${RAIL_ROW_CURRENT} ${RAIL_ROW_IDLE}`).not.toContain("accent");
  });
});
