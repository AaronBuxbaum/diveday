// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { TripDiveFields } from "./TripDiveFields";

const staff = staffTranslator("en-US");

afterEach(cleanup);

function frame() {
  return screen.getByRole("heading", { name: "Dive plan" }).closest("section");
}

/**
 * **The Dive plan is drawn like the groups around it, on whichever form it
 * sits in.** It hard-coded a 20px panel corner and a 16px phone inset, where
 * the schedule builder's other groups are 12px-cornered fieldsets inset 20px
 * and the trip page's are sunken insets: in the builder a 20px corner sat
 * inside a 12px add panel, and its title started 4px nearer its border than
 * Pay at booking's and Repeat's (pixel-craft K-95).
 */
describe("the Dive plan's frame", () => {
  it.each([
    ["the trip page's sunken inset", "rounded-inset bg-surface-sunken p-4 sm:p-5"],
    ["the builder's fieldset", "rounded-lg border border-border bg-surface p-5"],
  ])("takes the caller's frame whole: %s", (_, frameClassName) => {
    renderStaff(<TripDiveFields diveSites={[]} frameClassName={frameClassName} />);

    expect(frame()?.getAttribute("class")).toBe(frameClassName);
  });
});

/**
 * A line the caller has about dive one's site (the schedule builder's tide at
 * the chosen site) is that select's own description: under its box, in a
 * field description's type, and read with it (pixel-craft K-337). Only dive
 * one's, the site `onFirstDiveSiteChange` reports.
 */
describe("dive one's site description", () => {
  const sites = [{ id: "molasses", name: "Molasses Reef" }];
  const describedBy = (control: Element | null) =>
    (control?.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? "");

  it("describes dive one's site select, and no other dive's", () => {
    const { container } = renderStaff(
      <TripDiveFields
        diveSites={sites}
        frameClassName=""
        firstDiveSiteDescription="Next high water at 9:12 AM."
      />,
    );

    expect(describedBy(container.querySelector('select[name="dive-1-siteId"]'))).toEqual([
      "Next high water at 9:12 AM.",
    ]);
    expect(
      container.querySelector('select[name="dive-2-siteId"]')?.getAttribute("aria-describedby"),
    ).toBeNull();
  });

  it("describes nothing while there is nothing to say", () => {
    const { container } = renderStaff(
      <TripDiveFields diveSites={sites} frameClassName="" firstDiveSiteDescription={null} />,
    );

    expect(
      container.querySelector('select[name="dive-1-siteId"]')?.getAttribute("aria-describedby"),
    ).toBeNull();
  });
});

describe("five-dive course plans", () => {
  it("offers five dives only for a course and preserves the fifth draft if the course is temporarily removed", () => {
    const view = (maxDives: 4 | 5) => (
      <form data-testid="trip-form">
        <TripDiveFields diveSites={[]} frameClassName="" maxDives={maxDives} />
      </form>
    );
    const { container, rerender } = renderStaff(view(4));
    const select = screen.getByLabelText(staff("shared.tripDiveFields.numberOfDivesLabel"));
    expect(screen.queryByRole("option", { name: "5 dives" })).toBeNull();
    rerender(view(5));
    fireEvent.change(select, { target: { value: "5" } });
    const fifth = container.querySelector<HTMLInputElement>('input[name="dive-5-title"]');
    if (!fifth) throw new Error("fifth dive control missing");
    fireEvent.change(fifth, { target: { value: "Deep practice" } });
    expect(select).toHaveValue("5");
    rerender(view(4));
    expect(select).toHaveValue("4");
    const form = instance(screen.getByTestId("trip-form"), HTMLFormElement);
    expect(new FormData(form).get("dive-5-title")).toBeNull();
    rerender(view(5));
    expect(select).toHaveValue("5");
    expect(fifth).toHaveValue("Deep practice");
  });

  it("opens an existing five-dive course without truncating its plan", () => {
    renderStaff(<TripDiveFields diveSites={[]} frameClassName="" maxDives={5} initialCount={5} />);
    expect(screen.getByLabelText(staff("shared.tripDiveFields.numberOfDivesLabel"))).toHaveValue(
      "5",
    );
    expect(screen.getByRole("group", { name: "Dive 5" })).toBeVisible();
  });
});
