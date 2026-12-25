// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { navigateTo } from "@/test/client-navigation";
import { renderDiver } from "@/test/intl";
import { ScheduleFilters } from "./ScheduleFilters";

const diver = diverTranslator("en-US");

beforeEach(() => navigateTo("/s/blue-mantis"));

afterEach(cleanup);

function filters(canDiveFilter: string | null = "open_water") {
  return renderDiver(
    <ScheduleFilters
      month={null}
      lens={null}
      tripTypeFilter={null}
      hasSpaceFilter={false}
      canDiveFilter={canDiveFilter}
      hideAboveFilter={false}
      canDiveLevels={["open_water", "advanced_open_water"]}
    />,
  );
}

/** **On a phone the filters stand in one column**. */
describe("the filter form's layout", () => {
  it("is a column below sm, every control the form's width", () => {
    const { container } = filters();
    const row = screen
      .getByRole("combobox", { name: diver("schedule.filters.tripType") })
      .closest("[id] > div");

    expect(row).toBe(container.querySelector("form > div[id] > div"));
    expect(row).toHaveClass("flex", "flex-wrap", "max-sm:flex-col", "max-sm:items-stretch");
  });

  it("keeps all four controls in that one column", () => {
    filters();
    const row = screen
      .getByRole("combobox", { name: diver("schedule.filters.tripType") })
      .closest("[id] > div");

    for (const control of [
      screen.getByRole("combobox", { name: diver("schedule.filters.canDive") }),
      screen.getByRole("combobox", { name: diver("schedule.filters.partySize") }),
      screen.getByRole("checkbox", { name: diver("schedule.filters.hideAboveLevel") }),
    ]) {
      expect(control.closest("[id] > div")).toBe(row);
    }
  });
});

/**
 * **One row, one toggle**: the filters sit beside the chips and the month rail, and "Filter trips"
 * opens the panel under that row.
 */
describe("the More filters toggle", () => {
  it("opens and closes the panel it controls", () => {
    filters(null);
    const toggle = screen.getByRole("button", { name: diver("schedule.filters.disclosure") });
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");

    expect(panel).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(panel).toHaveAttribute("hidden");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveAttribute("hidden");
  });

  it("starts open while a filter is set", () => {
    filters("open_water");
    expect(
      screen.getByRole("button", { name: diver("schedule.filters.disclosure") }),
    ).toHaveAttribute("aria-expanded", "true");
  });
});

describe("the collapsed filter selection", () => {
  it("summarizes only the non-lens selections while the controls are closed", () => {
    renderDiver(
      <ScheduleFilters
        month={null}
        lens="wrecks"
        tripTypeFilter="fun_dive"
        hasSpaceFilter
        canDiveFilter={null}
        hideAboveFilter={false}
        canDiveLevels={["open_water", "advanced_open_water"]}
      />,
    );
    const toggle = screen.getByRole("button", { name: diver("schedule.filters.disclosure") });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Fun dive · Has space")).toBeInTheDocument();
    expect(screen.queryByText("Wrecks · Fun dive · Has space")).not.toBeInTheDocument();
    const form = toggle.closest("form");
    expect(form).not.toBeNull();
    expect(new FormData(form ?? undefined).get("lens")).toBe("wrecks");
    expect(new FormData(form ?? undefined).get("tripType")).toBe("fun_dive");
    fireEvent.click(toggle);
    expect(screen.getByRole("combobox", { name: diver("schedule.filters.partySize") })).toHaveValue(
      "",
    );
  });
});

it("offers the party count inside the filters and bounds it to eight", () => {
  filters(null);
  fireEvent.click(screen.getByRole("button", { name: diver("schedule.filters.disclosure") }));
  const count = screen.getByRole("combobox", { name: diver("schedule.filters.partySize") });
  expect(count).toBeVisible();
  expect(
    screen.getAllByRole("option").filter((option) => option.closest("select") === count),
  ).toHaveLength(9);
});
