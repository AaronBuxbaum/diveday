import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/(marketing)/product/_components/OneListBand.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "mockupFrame");

describe("mockupFrame", () => {
  it.each([
    ["a corner", '<MarketingMockup label="x" className="w-full rounded-lg">y</MarketingMockup>'],
    ["a border", '<MarketingMockup label="x" className="border">y</MarketingMockup>'],
    ["a shadow behind a variant", '<MarketingMockup label="x" className="md:shadow-lg" />'],
    ["a computed className", '<MarketingMockup label="x" className={cls}>y</MarketingMockup>'],
    ["a template className", '<MarketingMockup label="x" className={`mt-8 ${gap}`} />'],
  ])("refuses %s", (_name, element) => {
    expect(lint(`export const C = () => ${element};`)).toHaveLength(1);
  });

  it.each([
    [
      "layout utilities",
      '<MarketingMockup label="x" className="w-full max-w-xl justify-self-center">y</MarketingMockup>',
    ],
    ["no className", '<MarketingMockup label="x" frame="screen">y</MarketingMockup>'],
    [
      "a corner on a child",
      '<MarketingMockup label="x"><div className="rounded-lg" /></MarketingMockup>',
    ],
    ["another component", '<MarketingFrame className="rounded-lg" />'],
  ])("leaves %s alone", (_name, element) => {
    expect(lint(`export const C = () => ${element};`)).toEqual([]);
  });

  it("leaves tests alone", () => {
    expect(
      lint(
        'export const C = () => <MarketingMockup label="x" className="border" />;',
        "src/x.test.tsx",
      ),
    ).toEqual([]);
  });
});
