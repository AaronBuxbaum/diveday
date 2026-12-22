import { describe, expect, it } from "vitest";
import { compareCopyTypes, countCopyFields, isProductCode } from "./check-copy-types.mjs";

describe("countCopyFields", () => {
  it("counts the words of a copy type, nested sections and sentence builders included", () => {
    expect(
      countCopyFields(`export type BoardCopy = {
        add: string;
        hint?: string | null;
        seats: (count: number) => string;
        undo(name: string): string;
        row: { move: string };
        count: number;
      };`),
    ).toBe(5);
    expect(countCopyFields("interface PanelLabels { save: string }")).toBe(1);
  });

  it("counts an inline copy prop on a component", () => {
    expect(
      countCopyFields(
        "export function Save({ copy }: { copy: { save: string; saving: string }; id: string }) { return <b>{copy.save}</b>; }",
      ),
    ).toBe(2);
  });

  it("leaves data, borrowed types and a builder's arguments alone", () => {
    expect(countCopyFields("type Boat = { id: string; name: string };")).toBe(0);
    expect(countCopyFields("type Props = { copy: BoardCopy };")).toBe(0);
    expect(
      countCopyFields("type BoardCopy = { moved: (trip: { title: string }) => string };"),
    ).toBe(1);
  });
});

describe("compareCopyTypes", () => {
  it("refuses a rise and a new file, and accepts a fall", () => {
    const allowed = { "src/app/a.tsx": 2 };
    expect(compareCopyTypes({ "src/app/a.tsx": 1 }, allowed)).toEqual([]);
    expect(compareCopyTypes({ "src/app/a.tsx": 3 }, allowed)).toEqual([
      expect.stringContaining("1 more than the 2 banked"),
    ]);
    expect(compareCopyTypes({ "src/app/b.tsx": 1 }, allowed)).toEqual([
      expect.stringContaining("none banked"),
    ]);
  });
});

it("holds product code, not its tests or fixtures", () => {
  expect(isProductCode("src/app/shop/Board.tsx")).toBe(true);
  expect(isProductCode("src/components/Save.ts")).toBe(true);
  expect(isProductCode("src/app/shop/Board.test.tsx")).toBe(false);
  expect(isProductCode("src/lib/words.ts")).toBe(false);
});
