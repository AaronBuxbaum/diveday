// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TripUnitToCheckIn } from "@/db/gear/gear";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { PrepBackFromBoat } from "./PrepBackFromBoat";
import { t } from "./prep.test-support";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const UNITS: TripUnitToCheckIn[] = [
  {
    reservationId: "r1",
    gearItemId: "g1",
    kind: "bcd",
    label: "BCD #21",
    size: "M",
    bookingId: "b1",
    personName: "Nadia Osei",
  },
  {
    reservationId: "r2",
    gearItemId: "g2",
    kind: "regulator",
    label: "Reg #21",
    size: null,
    bookingId: "b1",
    personName: "Nadia Osei",
  },
];

/** Kit comes back by boat, not by date. */
describe("PrepBackFromBoat", () => {
  it("counts the units still out and gives each its own row", () => {
    render(
      <PrepBackFromBoat
        units={UNITS}
        tripId="t1"
        t={t}
        idPrefix={undefined}
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    const section = screen.getByRole("region", { name: staff("gear.prep.backHeading") });
    expect(within(section).getByText("2 units to check in")).toBeTruthy();
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("BCD #21");
    expect(rows[0]?.textContent).toContain("Nadia Osei");
    expect(
      within(section).getAllByRole("button", { name: staff("gear.prep.backUnit") }),
    ).toHaveLength(2);
    expect(
      within(section).queryByRole("button", { name: staff("gear.prep.returnFitAdjusted") }),
    ).toBeNull();
  });

  it("asks what is wrong before a problem saves, and posts the unit it was tapped on", () => {
    const { container } = render(
      <PrepBackFromBoat
        units={UNITS}
        tripId="t1"
        t={t}
        idPrefix={undefined}
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    const [first] = screen.getAllByRole("button", { name: staff("gear.prep.backProblem") });
    if (!first) throw new Error("no problem button");
    fireEvent.click(first);
    const note = screen.getByRole("textbox", { name: staff("gear.prep.backNoteLabel") });
    expect(note.hasAttribute("required")).toBe(true);
    const form = note.closest("form");
    expect(form?.querySelector<HTMLInputElement>("input[name=reservationId]")?.value).toBe("r1");
    expect(
      within(instance(form, HTMLElement)).queryByRole("button", {
        name: staff("gear.prep.backUnit"),
      }),
    ).toBeNull();
    expect(container.querySelectorAll("input[name=note]")).toHaveLength(1);
  });

  it("says nothing when every unit is home", () => {
    const { container } = render(
      <PrepBackFromBoat
        units={[]}
        tripId="t1"
        t={t}
        idPrefix={undefined}
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    expect(container.firstElementChild).toBeNull();
  });

  it("offers to pull the one unit to the bench, ticked for life support and not otherwise", () => {
    const fins: TripUnitToCheckIn = {
      reservationId: "r3",
      gearItemId: "g3",
      kind: "fins",
      label: "Fins #3",
      size: "M",
      bookingId: "b1",
      personName: "Nadia Osei",
    };
    render(
      <PrepBackFromBoat
        units={[...UNITS, fins]}
        tripId="t1"
        t={t}
        idPrefix={undefined}
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    for (const button of screen.getAllByRole("button", { name: staff("gear.prep.backProblem") })) {
      fireEvent.click(button);
    }
    const boxes = screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes.map((box) => [box.value, box.name, box.checked])).toEqual([
      ["g1", "pull", true],
      ["g2", "pull", true],
      ["g3", "pull", false],
    ]);
  });
});
