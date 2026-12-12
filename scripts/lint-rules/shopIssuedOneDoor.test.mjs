import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const call = 'import { issueShopCertification } from "@/db/boarding/readiness";\n';

describe("shopIssuedOneDoor", () => {
  it.each([
    "issueShopCertification",
    "issueShopSpecialtyCertification",
    "issueShopNitroxCertification",
  ])("refuses %s outside the roster's course actions", (name) => {
    const source = `import { ${name} } from "@/db/boarding/readiness";\n`;
    expect(
      refusals(
        {
          "src/db/trips/trips-record.ts": source,
          "src/features/boarding/roll-call/close.ts": source,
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
          "src/db/boarding/readiness/shop-issued.ts":
            "export async function issueShopCertification() {}\n",
          "src/db/boarding/readiness/index.ts":
            'export { issueShopCertification } from "./shop-issued";\n',
          "src/test/shop-facts/recap-states.ts": call,
          "src/db/boarding/readiness/shop-issued.test.ts": call,
        },
        "shopIssuedOneDoor",
      ),
    ).toEqual([]);
  });
});
