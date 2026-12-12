import { describe, expect, it } from "vitest";
import { DEMO_RECAP_BOOKING_ID, LISTED_SHOP_SLUGS, MINTED_DEMO_BRAND_COLOR } from "./identifiers";

describe("browser seed identifiers", () => {
  it("preserves the pinned links, listed shops and branded colour", () => {
    expect(DEMO_RECAP_BOOKING_ID).toBe("0de3c0de-1eaf-4b0a-9c0f-000000000001");
    expect(LISTED_SHOP_SLUGS).toEqual(["reef-line-divers", "keys-current-charters"]);
    expect(MINTED_DEMO_BRAND_COLOR).toBe("#158462");
  });
});
