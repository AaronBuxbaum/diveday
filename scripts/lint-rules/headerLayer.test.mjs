import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/divers/[personId]/_components/SpecialtyCards.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "headerLayer");

describe("headerLayer", () => {
  it.each([
    ["a popover tied with the bar", '<div className="absolute right-0 z-30 mt-2" />'],
    ["a popover above the bar", '<div className="absolute z-40" />'],
    ["a pinned panel", '<div className="sticky top-(--chrome-h) z-50" />'],
    ["the layer before the position", '<div className="z-30 md:absolute" />'],
    ["a three-digit layer", '<div className="absolute z-100" />'],
  ])("refuses %s", (_name, element) => {
    expect(lint(`export const P = () => ${element};`)).toHaveLength(1);
  });

  it("refuses a class string outside JSX", () => {
    expect(lint('export const PANEL = "absolute left-0 z-30";')).toHaveLength(1);
  });

  it.each([
    ["a popover under the bar", '<div className="absolute right-0 z-20" />'],
    ["a fixed overlay", '<div className="fixed inset-x-0 bottom-0 z-50" />'],
    ["a layer with no position", '<div className="relative z-30" />'],
    [
      "a position and a layer in two strings",
      '<div className={cx("absolute", other)} data-z="z-40" />',
    ],
  ])("leaves %s alone", (_name, element) => {
    expect(lint(`export const P = () => ${element};`)).toEqual([]);
  });

  it("leaves the chrome module, the demo banner and tests alone", () => {
    const body = 'export const P = () => <div className="absolute z-40" />;';
    expect(lint(body, "src/components/chrome/ChromeBar.tsx")).toEqual([]);
    expect(lint(body, "src/components/DemoBanner.tsx")).toEqual([]);
    expect(lint(body, "src/components/Popover.test.tsx")).toEqual([]);
  });
});
