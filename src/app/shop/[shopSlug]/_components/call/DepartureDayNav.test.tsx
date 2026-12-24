// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { DepartureDayNav, DepartureDaySteps } from "./DepartureDayNav";

afterEach(cleanup);

const t = staffTranslator("en-US");

describe("DepartureDayNav", () => {
  it("offers no Earlier days on today's window, and never a day before today", () => {
    render(
      <>
        <DepartureDayNav
          action="/shop/blue-mantis"
          day="2026-10-07"
          today="2026-10-07"
          carry={{ call: "1" }}
          t={t}
        />
        <DepartureDaySteps
          earlierHref={null}
          laterHref="/shop/blue-mantis?call=1&from=2026-10-09"
          t={t}
        />
      </>,
    );
    expect(screen.queryByRole("link", { name: t("bookings.new.day.earlier") })).toBeNull();
    expect(screen.getByRole("link", { name: t("bookings.new.day.later") })).toHaveAttribute(
      "href",
      "/shop/blue-mantis?call=1&from=2026-10-09",
    );
    const day = screen.getByLabelText("Day");
    expect(day).toHaveAttribute("name", "from");
    expect(day).toHaveAttribute("min", "2026-10-07");
    expect(day).toHaveValue("2026-10-07");
  });

  it("keeps the panel open, and the request being booked, through a jump to another day", () => {
    const { container } = render(
      <>
        <DepartureDayNav
          action="/shop/blue-mantis"
          day="2026-10-20"
          today="2026-10-07"
          carry={{ call: "1", request: "0b8a0c9e-0000-4000-8000-000000000001" }}
          t={t}
        />
        <DepartureDaySteps
          earlierHref="/shop/blue-mantis?call=1&from=2026-10-18"
          laterHref="/shop/blue-mantis?call=1&from=2026-10-22"
          t={t}
        />
      </>,
    );
    expect(screen.getByRole("link", { name: t("bookings.new.day.earlier") })).toBeInTheDocument();
    const hidden = container.querySelector('input[type="hidden"][name="request"]');
    expect(hidden).toHaveAttribute("value", "0b8a0c9e-0000-4000-8000-000000000001");
    expect(container.querySelector('input[type="hidden"][name="call"]')).toHaveAttribute(
      "value",
      "1",
    );
    expect(container.querySelector("form")).toHaveAttribute("method", "get");
  });
});
