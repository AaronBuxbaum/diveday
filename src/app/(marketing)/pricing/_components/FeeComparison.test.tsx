// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { renderDiver } from "@/test/intl";
import { FeeComparison } from "./FeeComparison";

const diver = diverTranslator("en-US");

const renderIt = () =>
  renderDiver(
    <FeeComparison
      fareHarborName="FareHarbor"
      locale="en-US"
      diveDay={{ monthlyCents: 0, basisPoints: 100 }}
    />,
    "en-US",
    ["marketing.pricing.compare"],
  );

afterEach(cleanup);

describe("FeeComparison", () => {
  it("takes each percent off the whole $30,000, the same amount in both columns", () => {
    renderIt();
    expect(
      screen.getAllByText(diver("marketing.pricing.compare.lines.free")).length,
    ).toBeGreaterThan(1);
    expect(screen.queryByRole("switch")).toBeNull();
    const booking = screen.getByRole("row", { name: /Booking fee/ });
    expect(booking.textContent).toContain("6% ($1,800)");
    expect(booking.textContent).toContain("1% ($300)");
    // 37% of $30,000 comes through the agencies: 2% of $11,100, on top.
    const ota = screen.getByRole("row", { name: /OTA booking fee/ });
    expect(ota.textContent).toContain("2% ($222)");
    expect(screen.getByText(/Assumes 37% of bookings/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: diver("marketing.pricing.compare.otaSource") })
        .getAttribute("href"),
    ).toBe("https://arival.travel/article/direct-bookings-dive-otas-rise/");
    expect(
      screen.getByText(diver("marketing.pricing.compare.systems.fareharbor.estimated")),
    ).toBeTruthy();
  });
});
