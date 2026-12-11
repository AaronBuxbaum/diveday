// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { StudentsBelowLevel } from "./StudentsBelowLevel";

afterEach(cleanup);
const t = staffTranslator("en-US");

describe("students below their session's level", () => {
  it("names each student and links to their session", () => {
    render(
      <StudentsBelowLevel
        students={[
          {
            bookingId: "b1",
            tripId: "trip-1",
            startsAt: new Date("2026-12-20T15:00:00Z"),
            fullName: "Ana Ruiz",
          },
        ]}
        shopSlug="blue-mantis"
        locale="en-US"
        timeZone="America/New_York"
        t={t}
      />,
    );
    expect(
      screen.getByText(
        "1 booked student is now below their session’s level. Their seats stay booked.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: /Ana Ruiz/ })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/trips/trip-1",
    );
  });

  it("draws nothing when nobody is below", () => {
    const { container } = render(
      <StudentsBelowLevel
        students={[]}
        shopSlug="blue-mantis"
        locale="en-US"
        timeZone="UTC"
        t={t}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
