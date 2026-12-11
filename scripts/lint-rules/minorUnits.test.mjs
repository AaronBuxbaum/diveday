import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/ai/website-reading.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "minorUnits");

describe("minorUnits", () => {
  it.each([
    ["a price read off a page", "const value = Math.round(price * 100);"],
    ["stored cents shown as dollars", "const shown = (line.priceCents / 100).toFixed(2);"],
    ["a member read", "const shown = String(offer.monthlyCents / 100);"],
    ["the hundred first", "const minor = 100 * amount;"],
    ["a parsed figure", "const minor = Number(form.depositAmount) * 100;"],
    ["an optional chain", "const shown = order?.totalCents / 100;"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it("names the money module in its message", () => {
    const { diagnostics } = lintFixtures({ [FILE]: "const x = amountCents / 100;\n" });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "minorUnits");
    expect(refusal?.message).toMatch(/minorToMajor or majorToMinor/);
  });

  it.each([
    ["percent arithmetic on a total", "const off = Math.ceil((total * percent) / 100);"],
    ["a share as a percentage", "const pct = Math.round((boarded / total) * 100);"],
    ["a percent field", "const share = discountPercent / 100;"],
    ["the converters", 'const minor = majorToMinor(price, "jpy");'],
    ["another divisor", "const tenths = amountCents / 10;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/lib/money/money.ts",
    "src/lib/money/payments/stripe-amounts.ts",
    "src/db/seed/history.ts",
    "src/lib/money/money.test.ts",
  ])("leaves %s alone", (file) => {
    expect(lint("const minor = amount * 100;", file)).toEqual([]);
  });
});
