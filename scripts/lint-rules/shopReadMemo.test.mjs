import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const PAGE = "src/app/s/[shopSlug]/trips/page.tsx";
const ACTIONS = "src/app/s/[shopSlug]/trips/actions.ts";
const unmemoized = "export async function read(db, slug) {\n  return getShopBySlug(db, slug);\n}\n";
const memoized = "export async function read(slug) {\n  return shopBySlugCached(slug);\n}\n";

describe("shopReadMemo", () => {
  it("refuses the unmemoized read on a storefront render path", () => {
    expect(refusals({ [PAGE]: unmemoized }, "shopReadMemo")).toEqual([`${PAGE}:2`]);
    expect(refusals({ [PAGE]: memoized }, "shopReadMemo")).toEqual([]);
  });

  it("lets an action, a route, an image and a test read without the memo, and leaves the staff app alone", () => {
    for (const file of [
      ACTIONS,
      "src/app/s/[shopSlug]/feed/route.ts",
      "src/app/s/[shopSlug]/opengraph-image.tsx",
      "src/app/s/[shopSlug]/trips/page.test.tsx",
      "src/app/shop/[shopSlug]/page.tsx",
    ]) {
      expect(refusals({ [file]: unmemoized }, "shopReadMemo")).toEqual([]);
    }
  });
});

describe("shopReadInAction", () => {
  it("keeps the render's memo out of a storefront action", () => {
    expect(refusals({ [ACTIONS]: memoized }, "shopReadInAction")).toEqual([`${ACTIONS}:2`]);
    expect(refusals({ [ACTIONS]: unmemoized }, "shopReadInAction")).toEqual([]);
    expect(refusals({ [PAGE]: memoized }, "shopReadInAction")).toEqual([]);
  });
});
