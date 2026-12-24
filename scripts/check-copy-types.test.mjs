import { describe, expect, it } from "vitest";
import { copyFieldLines, isProductCode, judgeCopyTypes } from "./check-copy-types.mjs";

const countCopyFields = (...args) => copyFieldLines(...args).length;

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

it("holds product code, not its tests or fixtures", () => {
  expect(isProductCode("src/app/shop/Board.tsx")).toBe(true);
  expect(isProductCode("src/components/Save.ts")).toBe(true);
  expect(isProductCode("src/app/shop/Board.test.tsx")).toBe(false);
  expect(isProductCode("src/lib/words.ts")).toBe(false);
});

describe("the tag", () => {
  const source = (tag, type) => `type FormCopy = {\n${tag}  title: ${type};\n};\n`;
  const tag = "  // copy-type-ok: there when the rule was set\n";

  it("refuses an untagged word and a stale tag, and passes a tagged one", () => {
    expect(judgeCopyTypes("src/app/a.tsx", source("", "string"))).toHaveLength(1);
    expect(judgeCopyTypes("src/app/a.tsx", source(tag, "number"))[0]).toContain(
      "nothing to excuse",
    );
    expect(judgeCopyTypes("src/app/a.tsx", source(tag, "string"))).toEqual([]);
  });
});
