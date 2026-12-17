// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TONE_PANEL_CLASS } from "@/components/ui/card";
import { staffTranslator } from "@/i18n/staff-messages";
import { MinimumSeatsBand } from "./MinimumSeatsBand";

afterEach(cleanup);

const t = staffTranslator("en-US");

/** A departure far enough out that its decision is still ahead: "short". */
const trip = {
  minimumBookings: 4,
  minimumDecisionHours: 24,
  startsAt: new Date("2099-01-10T13:00:00Z"),
  capacity: 12,
};

function renderBand(booked: number) {
  return render(
    <MinimumSeatsBand
      trip={trip}
      booked={booked}
      locale="en-US"
      timeZone="America/New_York"
      t={t}
    />,
  );
}

/** **The band is a card in a tone**. */
describe("MinimumSeatsBand", () => {
  it("takes the tone panel's geometry, keeping its own tone", () => {
    const { container } = renderBand(1);
    const band = container.querySelector("section");
    expect(band).toHaveClass(...TONE_PANEL_CLASS.split(" "), "border-warning/40", "bg-warning/10");
    expect(band).not.toHaveClass("p-5");
  });

  /**
   * A heading that wraps shares its words between its lines: at 390 "3 divers short of the 6 this
   * departure needs" left "needs" alone on the second line.
   */
  it("balances its heading's lines", () => {
    const { getByRole } = renderBand(1);
    expect(getByRole("heading", { level: 2 })).toHaveClass("text-balance");
  });

  it("says nothing once the departure has its head count", () => {
    const { container } = renderBand(4);
    expect(container).toBeEmptyDOMElement();
  });
});
