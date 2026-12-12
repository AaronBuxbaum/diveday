import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const SPEC = "e2e/visual-orders.spec.ts";
const lint = (body, file = SPEC) =>
  refusals({ [file]: `export async function walk(page, id) {\n${body}\n}\n` }, "visualFilter");

describe("visualFilter", () => {
  it("refuses a filter that narrows a visual capture, literal or interpolated", () => {
    expect(lint('  await page.goto("/shop/reef/orders?filter=paid");')).toEqual([`${SPEC}:2`]);
    expect(lint("  await page.goto(`/shop/reef/orders/${id}?view=list&filter=open`);")).toEqual([
      `${SPEC}:2`,
    ]);
  });

  it("leaves other query strings and specs that are not visual captures alone", () => {
    expect(lint('  await page.goto("/shop/reef/orders?view=list");')).toEqual([]);
    expect(
      lint('  await page.goto("/shop/reef/orders?filter=paid");', "e2e/orders.spec.ts"),
    ).toEqual([]);
  });

  it("takes a reasoned exception on the line above", () => {
    expect(
      lint(
        '  // biome-ignore lint/plugin/visualFilter: the deleted view is its own state\n  await page.goto("/shop/reef/divers?filter=removed");',
      ),
    ).toEqual([]);
  });
});
