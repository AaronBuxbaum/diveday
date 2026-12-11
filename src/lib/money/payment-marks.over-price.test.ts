import { describe, expect, it } from "vitest";
import { handMarkOverPriceCents } from "./payment-marks";

describe("a hand-recorded amount over what the seat still owes", () => {
  it("names the difference when the amount passes the seat's price", () => {
    expect(handMarkOverPriceCents("130", 12_000, "usd")).toBe(1_000);
    expect(handMarkOverPriceCents("54.50", 5_000, "usd")).toBe(450);
  });

  it("says nothing at or under the price", () => {
    expect(handMarkOverPriceCents("120", 12_000, "usd")).toBeNull();
    expect(handMarkOverPriceCents("20", 12_000, "usd")).toBeNull();
  });

  it("says nothing for a seat with no price, a blank box or an unreadable figure", () => {
    expect(handMarkOverPriceCents("500", null, "usd")).toBeNull();
    expect(handMarkOverPriceCents("", 12_000, "usd")).toBeNull();
    expect(handMarkOverPriceCents("12abc", 12_000, "usd")).toBeNull();
  });

  it("reads a zero-decimal currency in its own unit", () => {
    expect(handMarkOverPriceCents("16000", 15_000, "jpy")).toBe(1_000);
  });
});
