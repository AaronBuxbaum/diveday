import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/schedule/board/_components/CrewChip.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "typedCross");
const CROSS = String.fromCodePoint(0xd7);

describe("typedCross", () => {
  it.each([
    ["a button that is only the cross", `<button type="button">${CROSS}</button>`],
    ["a padded cross", `<button type="button"> ${CROSS} </button>`],
    ["a cross between two tags", `<span><i />${CROSS}<b /></span>`],
    ["a pending label", `<SubmitButton pendingLabel="${CROSS}">Remove</SubmitButton>`],
  ])("refuses %s", (_name, element) => {
    expect(lint(`export const C = () => ${element};`)).toHaveLength(1);
  });

  it("refuses a cross typed into markup held in a string", () => {
    expect(lint(`export const HTML = "<button>${CROSS}</button>";`)).toHaveLength(1);
  });

  it.each([
    ["the drawn glyph", '<button type="button"><DiveDayIcon name="close" /></button>'],
    ["a quantity", `<span className="text-muted"> ${CROSS} {line.quantity}</span>`],
    ["a cross inside an expression", `<span>{offline ? "${CROSS}" : "ok"}</span>`],
    ["a dimension", `<span>3 ${CROSS} 4</span>`],
  ])("leaves %s alone", (_name, element) => {
    expect(lint(`export const C = () => ${element};`)).toEqual([]);
  });

  it("leaves tests alone", () => {
    expect(
      lint(`export const C = () => <button>${CROSS}</button>;`, "src/components/C.test.tsx"),
    ).toEqual([]);
  });
});
