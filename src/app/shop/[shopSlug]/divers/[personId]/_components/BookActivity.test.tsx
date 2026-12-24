// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { aDiverProfile } from "@/test/diver-profile";
import { aShop } from "@/test/shop";
import { anUpcomingTrip } from "@/test/upcoming-trip";
import { BookActivity } from "./BookActivity";
import type { UpcomingTrip } from "./shared";

vi.mock("@/app/actions/seat-diver", () => ({ seatExistingDiverAction: vi.fn() }));
afterEach(cleanup);

const personId = "00000000-0000-4000-8000-000000000001";
const diver = aDiverProfile({ person: { email: "diver@example.test" } });
const shop = aShop({ timezone: "America/New_York" });
const t = staffTranslator("en-US");
const trip = anUpcomingTrip({
  id: "00000000-0000-4000-8000-000000000002",
  startsAt: new Date("2031-01-01T23:00:00Z"),
  title: "Later reef",
  course: null,
});

function picker(page = 1, upcoming: UpcomingTrip[] = [trip], pageCount = 2) {
  return render(
    <BookActivity
      diver={diver}
      shop={shop}
      locale="en-US"
      t={t}
      upcoming={upcoming}
      shopSlug="blue-mantis"
      personId={personId}
      pagination={{ page, pageCount }}
      query={{
        activity: "3",
        gate: ["signed-gate", "second-gate"],
        edit: "contact",
        notice: "booked",
        undo: "undo-token",
        cardType: "open-water",
        by: "Staff",
        form: "book",
        undoNote: "33333333-3333-4333-8333-333333333333",
      }}
    />,
  );
}

describe("the record's booking continuation", () => {
  it("keeps the diver and durable query state without replaying consumed notices or edits", () => {
    const { container } = picker();
    container.querySelector("details")?.setAttribute("open", "");
    const later = screen.getByRole("link", { name: t("divers.bookActivity.laterDepartures") });
    const url = new URL(later.getAttribute("href") ?? "", "https://example.test");
    expect(url.pathname).toBe(`/shop/blue-mantis/divers/${personId}`);
    expect(url.searchParams.get("bookingPage")).toBe("2");
    expect(url.searchParams.get("activity")).toBe("3");
    expect(url.searchParams.getAll("gate")).toEqual(["signed-gate", "second-gate"]);
    for (const key of ["notice", "undo", "cardType", "by", "form", "edit", "undoNote"]) {
      expect(url.searchParams.has(key)).toBe(false);
    }
    expect(url.hash).toBe("#book-departure");
    expect(container.querySelector('input[name="personId"]')).toHaveValue(personId);
    expect(screen.getByRole("group", { name: /Jan.*1.*2031/ })).toBeInTheDocument();
  });

  it("holds the later page open and offers the earlier page without changing the diver", () => {
    const { container } = picker(2);
    expect(container.querySelector("details")).toHaveAttribute("open");
    const earlier = screen.getByRole("link", { name: t("divers.bookActivity.earlierDepartures") });
    const url = new URL(earlier.getAttribute("href") ?? "", "https://example.test");
    expect(url.pathname).toBe(`/shop/blue-mantis/divers/${personId}`);
    expect(url.searchParams.get("bookingPage")).toBe("1");
    expect(screen.getByRole("combobox", { name: "Departure" })).toHaveValue("");
    expect(screen.getByRole("option", { name: /Later reef/ })).toHaveValue(trip.id);
    expect(
      screen.queryByRole("link", { name: t("divers.bookActivity.laterDepartures") }),
    ).not.toBeInTheDocument();
  });

  it("shows an honest empty state and no unusable booking controls when nothing matches", () => {
    const { container } = picker(1, [], 1);
    container.querySelector("details")?.setAttribute("open", "");
    expect(screen.getByText(t("divers.bookActivity.noOpenActivities"))).toBeVisible();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Book" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });
});
