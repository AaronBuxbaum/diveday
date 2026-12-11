import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "e2e/visual-x.spec.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "screenshotMask");

describe("screenshotMask", () => {
  it.each([
    ["a mask list", "await expect(page).toHaveScreenshot({ mask: [page.getByText('3m ago')] });"],
    ["a quoted mask", 'await page.screenshot({ "mask": [clock] });'],
    ["a mask colour", "await page.screenshot({ maskColor: '#000' });"],
    ["a shorthand mask", "const mask = [clock];\nawait page.screenshot({ fullPage: true, mask });"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("refuses one in a harness module", () => {
    expect(lint("export const options = { mask: [] };", "e2e/visual-harness.ts")).toEqual([
      "e2e/visual-harness.ts:1",
    ]);
  });

  it("names the frozen clock in its message", () => {
    const { diagnostics } = lintFixtures({ [FILE]: "await page.screenshot({ mask: [] });\n" });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "screenshotMask");
    expect(refusal?.message).toMatch(/TEST_FROZEN_CLOCK/);
  });

  it.each([
    ["a full-page capture", "await page.screenshot({ fullPage: true, animations: 'disabled' });"],
    ["a word that only mentions it", "await field.fill('Blue mask in a black case');"],
    ["a longer key", "const row = { maskedCount: 2, maskName: 'x' };"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves a mask outside e2e alone", () => {
    expect(lint("export const style = { mask: 'url(#a)' };", "src/components/X.ts")).toEqual([]);
  });
});
