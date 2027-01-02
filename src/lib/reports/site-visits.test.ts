import { describe, expect, it } from "vitest";
import { arrivalSource, deviceOf, visitedPage } from "./site-visits";

const ID = "2a18e26b-92e4-4c7e-aac8-ca80b989b6c7";

describe("visitedPage", () => {
  it.each([
    ["/", "/", "marketing", null],
    ["/pricing?from=nav", "/pricing", "marketing", null],
    [`/s/blue-mantis/trips/${ID}?booking=secret`, "/s/[shop]/trips/[id]", "diver", "blue-mantis"],
    [
      "/shop/blue-mantis/blowout/day/2027-01-02",
      "/shop/[shop]/blowout/day/[date]",
      "staff",
      "blue-mantis",
    ],
    ["/shop/blue-mantis", "/shop/[shop]", "staff", "blue-mantis"],
    ["/sign-in", "/sign-in", "staff", null],
  ])("names %s", (path, page, area, shopSlug) => {
    expect(visitedPage(path)).toEqual({ page, area, shopSlug });
  });

  it("never keeps the token of a link that works as a key", () => {
    expect(visitedPage("/waivers/a-live-token")).toEqual({
      page: "/waivers/[token]",
      area: "link",
      shopSlug: null,
    });
  });

  it.each(["https://evil.example/", "//evil.example", ""])("refuses %j", (path) => {
    expect(visitedPage(path)).toBeNull();
  });
});

describe("arrivalSource", () => {
  const own = "www.dive.day";
  it.each([
    [
      { utmSource: " Email ", utmCampaign: "December", referrerHost: "mail.google.com" },
      "email",
      "december",
    ],
    [{ referrerHost: "www.google.com" }, "google.com", null],
    [{}, "direct", null],
    [{ referrerHost: "dive.day" }, null, null],
    [{ referrerHost: "<script>" }, "direct", null],
  ])("reads %j", (arrival, source, campaign) => {
    expect(arrivalSource(arrival, own)).toEqual({ source, campaign });
  });
});

it("tells a phone from a computer", () => {
  expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)")).toBe("phone");
  expect(deviceOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("computer");
});
