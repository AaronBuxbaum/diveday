import { describe, expect, it } from "vitest";
import { drillOrigin } from "./drill-4837/drill-origin.ts";

describe("drillOrigin", () => {
  it.each([
    "https://dive.day",
    "https://www.dive.day",
    "https://WWW.DIVE.DAY",
    "https://www.dive.day.",
    "https://dive.day..",
    "https://shop.dive.day/",
  ])("refuses the live host %s", (url) => {
    expect(() => drillOrigin(url)).toThrow("live DiveDay host");
  });

  it.each([
    "http://drill.example.com",
    "https://drill.example.com:8443",
    "https://user:pass@drill.example.com",
    "https://drill.example.com/api",
    "https://drill.example.com/?next=1",
    "not a url",
  ])("refuses %s, which is not a plain https origin", (url) => {
    expect(() => drillOrigin(url)).toThrow();
  });

  it("accepts an isolated host, including one that only ends in similar letters", () => {
    expect(drillOrigin("https://drill.example.com/")).toBe("https://drill.example.com");
    expect(drillOrigin("https://notdive.day")).toBe("https://notdive.day");
  });
});
