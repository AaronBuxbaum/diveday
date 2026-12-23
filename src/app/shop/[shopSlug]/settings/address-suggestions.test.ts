import { describe, expect, it } from "vitest";
import type { PlaceSuggestion } from "@/lib/shop-setup/address-lookup";
import { type AddressSuggestions, addressSuggestionsReducer } from "./address-suggestions";

const address = {
  addressStreet: "",
  addressLocality: "Key Largo",
  addressRegion: "FL",
  addressPostalCode: "",
  addressCountry: "US",
};
const suggestions: PlaceSuggestion[] = ["a", "b", "c"].map((id) => ({ id, label: id, address }));
const idle: AddressSuggestions = { at: "idle" };
const open = addressSuggestionsReducer(idle, {
  type: "answered",
  result: { status: "ok", suggestions },
});

function activeAfter(...steps: (1 | -1)[]) {
  const list = steps.reduce<AddressSuggestions>(
    (state, by) => addressSuggestionsReducer(state, { type: "stepped", by }),
    open,
  );
  return list.at === "open" ? list.active : "closed";
}

describe("addressSuggestionsReducer", () => {
  it("opens on no row, and wraps the arrow keys at both ends", () => {
    expect(activeAfter()).toBeNull();
    expect(activeAfter(1)).toBe(0);
    expect(activeAfter(-1)).toBe(2);
    expect(activeAfter(1, -1)).toBe(2);
    expect(activeAfter(1, 1, 1, 1)).toBe(0);
  });

  it("says why there is no list", () => {
    const none = addressSuggestionsReducer(open, {
      type: "answered",
      result: { status: "ok", suggestions: [] },
    });
    const resting = addressSuggestionsReducer(open, {
      type: "answered",
      result: { status: "rate_limited" },
    });
    const unavailable = addressSuggestionsReducer(open, {
      type: "answered",
      result: { status: "not_configured" },
    });
    expect([none.at, resting.at, unavailable.at]).toEqual(["none", "resting", "failed"]);
  });

  it("points at nothing once closed", () => {
    const closed = addressSuggestionsReducer(open, { type: "closed" });
    expect(addressSuggestionsReducer(closed, { type: "pointed", index: 1 })).toEqual(idle);
  });
});
