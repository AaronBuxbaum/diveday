import { describe, expect, it } from "vitest";
import { isSearchResults } from "./is-search-results";

const EMPTY = {
  divers: [],
  trips: [],
  diveSites: [],
  courses: [],
  orders: [],
  gear: [],
  workOrders: [],
};

describe("isSearchResults", () => {
  it("accepts the route's answer, with or without an answer card", () => {
    expect(isSearchResults({ ...EMPTY, answer: null })).toBe(true);
    expect(
      isSearchResults({
        ...EMPTY,
        divers: [{ id: "p", fullName: "Grace Mensah", detail: null }],
        gear: [{ id: "g", label: "BCD 4", status: "needs_service", detail: null }],
        answer: {
          kind: "day",
          title: "Thursday",
          lines: ["Two departures"],
          act: { label: "Open", href: "/shop/x" },
          more: null,
        },
      }),
    ).toBe(true);
  });

  it("refuses a body that is not a set of results", () => {
    expect(isSearchResults(null)).toBe(false);
    expect(isSearchResults({ error: "unauthorized" })).toBe(false);
    expect(isSearchResults({ ...EMPTY, divers: [{ id: "p" }] })).toBe(false);
    expect(
      isSearchResults({ ...EMPTY, gear: [{ id: "g", label: "x", status: "lost", detail: null }] }),
    ).toBe(false);
    expect(isSearchResults({ ...EMPTY, answer: { kind: "diver" } })).toBe(false);
  });
});
