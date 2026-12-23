import { describe, expect, it } from "vitest";
import { neighbourOf, nextRowId, ONE_BLANK_ROW, purchaseRowsReducer } from "./purchase-rows";

const three = purchaseRowsReducer(purchaseRowsReducer(ONE_BLANK_ROW, { type: "added" }), {
  type: "added",
});

describe("purchaseRowsReducer", () => {
  it("adds blank rows that never share an id with one still on the form", () => {
    expect(three.map((row) => row.id)).toEqual([0, 1, 2]);
    const withoutFirst = purchaseRowsReducer(three, { type: "removed", id: 0 });
    expect(nextRowId(withoutFirst)).toBe(3);
  });

  it("changes one row and leaves the others", () => {
    const changed = purchaseRowsReducer(three, {
      type: "changed",
      id: 1,
      change: { description: "Mask" },
    });
    expect(changed.map((row) => row.description)).toEqual(["", "Mask", ""]);
    expect(changed[0]).toBe(three[0]);
  });
});

it("hands focus to the next row, or the one above when the last goes", () => {
  expect(neighbourOf(three, 0)?.id).toBe(1);
  expect(neighbourOf(three, 2)?.id).toBe(1);
  expect(neighbourOf(ONE_BLANK_ROW, 0)).toBeUndefined();
});
