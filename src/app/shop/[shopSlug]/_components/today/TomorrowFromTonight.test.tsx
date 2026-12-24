// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { aStationClose } from "@/test/day-spine";
import type { EveningReading } from "./DaySpine";
import { EveningReadings, TomorrowFromTonight } from "./TomorrowFromTonight";

const staff = staffTranslator("en-US");

afterEach(cleanup);

describe("TomorrowFromTonight", () => {
  it("says tomorrow's load-out and prints tomorrow, never a free date", () => {
    render(
      <TomorrowFromTonight
        loadOut={{ departures: 2, tanks: { total: 42, air: 36, nitrox: 6 }, rentalPieces: 29 }}
        shopSlug="blue-mantis"
        t={staffTranslator("en-US")}
      />,
    );
    expect(screen.getByRole("heading", { name: staff("closeout.loadOut.heading") })).toBeTruthy();
    expect(
      screen.getByText(
        "42 tanks to fill (36 air, 6 nitrox) · 29 rental pieces to pick · 2 departures",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Print tomorrow" }).getAttribute("href")).toBe(
      "/shop/blue-mantis/print?day=tomorrow",
    );
  });

  it("says the load-out couldn't be loaded, and still prints tomorrow", () => {
    const t = staffTranslator("en-US");
    render(<TomorrowFromTonight loadOut="unread" shopSlug="blue-mantis" t={t} />);
    expect(screen.getByText(t("closeout.loadOut.unread"))).toBeTruthy();
    expect(screen.getByRole("link", { name: t("closeout.loadOut.print") })).toBeTruthy();
  });

  it("says tomorrow before the day is closing, and keeps the takings for when it is", () => {
    const loadOut = { departures: 1, tanks: { total: 8, air: 8, nitrox: 0 }, rentalPieces: 3 };
    const reading = (closing: boolean): EveningReading => ({
      close: {
        stations: [
          aStationClose({
            settled: closing,
            status: closing ? "all_home" : "still_out",
            diveNumber: 0,
          }),
        ],
        closing,
        out: 5,
        back: 5,
        divers: 4,
        crew: 1,
        allHome: closing,
        tomorrow: loadOut,
      },
      headCountCloses: new Map(),
      recapEditors: new Map(),
      firstEver: false,
      takings: { revenueCents: 123_450, tipsCents: 0, importedRecordCount: 0, boatTips: [] },
    });
    const props = {
      currency: "USD",
      locale: "en-US",
      timeZone: "America/New_York",
      shopSlug: "blue-mantis",
      t: staffTranslator("en-US"),
    };
    const { rerender } = render(<EveningReadings evening={reading(false)} {...props} />);
    expect(screen.getByRole("heading", { name: staff("closeout.loadOut.heading") })).toBeTruthy();
    const takings = () => document.getElementById("day-takings-label");
    expect(takings()).toBeNull();
    rerender(<EveningReadings evening={reading(true)} {...props} />);
    expect(takings()).not.toBeNull();
  });
});
