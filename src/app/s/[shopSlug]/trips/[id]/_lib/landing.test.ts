import { describe, expect, it } from "vitest";
import { landing, withParam } from "./landing";

const at = { shopSlug: "reef", tripId: "t1" };

describe("landing", () => {
  it("sends a booked diver to their own /ready page, opened on the celebration", () => {
    expect(landing({ ...at, embed: false, readinessToken: "abc", confirmToken: null })).toBe(
      "/ready/abc?booked=1",
    );
  });

  it("keeps the embed in its frame with the read-only confirm token", () => {
    expect(landing({ ...at, embed: true, readinessToken: "abc", confirmToken: "xyz" })).toBe(
      "/s/reef/embed/trip/t1?booking=xyz",
    );
  });

  it("degrades to the trip page, inside the frame when framed, when no token minted", () => {
    expect(landing({ ...at, embed: false, readinessToken: null, confirmToken: null })).toBe(
      "/s/reef/trips/t1",
    );
    expect(landing({ ...at, embed: true, readinessToken: "abc", confirmToken: null })).toBe(
      "/s/reef/embed/trip/t1",
    );
  });
});

describe("withParam", () => {
  it("joins a flag onto a landing with or without a query", () => {
    expect(withParam("/ready/abc?booked=1", "pay=due")).toBe("/ready/abc?booked=1&pay=due");
    expect(withParam("/s/reef/trips/t1", "pay=due")).toBe("/s/reef/trips/t1?pay=due");
  });
});
