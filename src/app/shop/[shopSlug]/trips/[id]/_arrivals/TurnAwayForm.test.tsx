// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { TurnAwayForm } from "./TurnAwayForm";
import "@/test/client-navigation";

afterEach(() => {
  cleanup();
});

const t = staffTranslator("en-US");

describe("the turn-away sheet", () => {
  it("keeps the one available reason selected", () => {
    render(
      <TurnAwayForm
        action={vi.fn(async () => {})}
        bookingId="booking-a"
        personName="Nadia Petrov"
        reasons={["identity"]}
        t={t}
      />,
    );
    expect(
      screen.getByRole("radio", { name: t("checkIn.turnAway.reason.identity") }),
    ).toBeChecked();
  });

  /** Every sheet of the opened guest ends on its confirm and "Never mind" (Move, Cancel). */
  it("draws its dismiss beside the confirm", () => {
    render(
      <TurnAwayForm
        action={vi.fn(async () => {})}
        bookingId="booking-a"
        personName="Nadia Petrov"
        reasons={["identity", "medical"]}
        t={t}
        dismiss={<button type="button">Never mind</button>}
      />,
    );
    expect(
      screen.getByRole("radio", { name: t("checkIn.turnAway.reason.identity") }),
    ).not.toBeChecked();
    const confirm = screen.getByRole("button", {
      name: t("checkIn.turnAway.confirmAriaLabel", { name: "Nadia Petrov" }),
    });
    expect(confirm.parentElement).toContainElement(
      screen.getByRole("button", { name: "Never mind" }),
    );
  });
});
