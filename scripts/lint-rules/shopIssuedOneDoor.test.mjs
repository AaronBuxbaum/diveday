import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const call = 'import { issueShopCard } from "@/db/boarding/readiness";\n';

describe("shopIssuedOneDoor", () => {
  it("refuses issueShopCard outside the roster's course actions", () => {
    expect(
      refusals(
        {
          "src/db/trips/trips-record.ts": call,
          "src/features/boarding/roll-call/close.ts": call,
        },
        "shopIssuedOneDoor",
      ),
    ).toEqual(["src/db/trips/trips-record.ts:1", "src/features/boarding/roll-call/close.ts:1"]);
  });

  it("leaves the roster's course actions, the writer, its barrel, fixtures and tests alone", () => {
    expect(
      refusals(
        {
          "src/app/shop/[shopSlug]/trips/[id]/course-actions.ts": call,
          "src/db/boarding/readiness/shop-issued.ts": "export async function issueShopCard() {}\n",
          "src/db/boarding/readiness/index.ts": 'export { issueShopCard } from "./shop-issued";\n',
          "src/test/shop-facts/recap-states.ts": call,
          "src/db/boarding/readiness/shop-issued.test.ts": call,
        },
        "shopIssuedOneDoor",
      ),
    ).toEqual([]);
  });
});
