// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { RepeatFields } from "./RepeatFields";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function renderFields() {
  return renderStaff(<RepeatFields startDate="2026-08-21" weekdayNames={WEEKDAYS} />);
}

describe("RepeatFields", () => {
  it("does not show a weekday selected while the form does not repeat", () => {
    renderFields();

    expect(screen.getByLabelText(staff("schedule.builder.howOftenLabel"))).toHaveValue("0");
    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(checkbox).not.toBeChecked();
    }
  });

  it("seeds the departure weekday only after repeating is chosen", async () => {
    const user = userEvent.setup();
    renderFields();

    await user.selectOptions(screen.getByLabelText(staff("schedule.builder.howOftenLabel")), "1");

    expect(screen.getByRole("checkbox", { name: "Friday" })).toBeChecked();
  });

  it("clears a weekday selection when repeating is turned off again", async () => {
    const user = userEvent.setup();
    renderFields();

    await user.selectOptions(screen.getByLabelText(staff("schedule.builder.howOftenLabel")), "1");
    await user.selectOptions(screen.getByLabelText(staff("schedule.builder.howOftenLabel")), "0");

    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(checkbox).not.toBeChecked();
    }
  });

  it("clears a bounded end date when repeating is turned off", async () => {
    const user = userEvent.setup();
    renderFields();

    await user.selectOptions(screen.getByLabelText(staff("schedule.builder.howOftenLabel")), "1");
    await user.selectOptions(screen.getByLabelText("Ends"), "on");
    expect(screen.getByLabelText(staff("schedule.builder.endsOnLabel"))).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(staff("schedule.builder.howOftenLabel")), "0");

    expect(screen.queryByLabelText(staff("schedule.builder.endsOnLabel"))).not.toBeInTheDocument();
    expect(screen.getByLabelText("Ends")).toHaveValue("never");
  });

  /**
   * The group's root carried `mt-4` for the one caller that sets it under a
   * sentence, and the schedule builder, where it is the first thing under its
   * fieldset's legend, opened 16px lower than the fieldset beside it (43px from
   * legend to first field against Pay at booking's 27, the pixel audit). The
   * caller that needs the gap owns it.
   */
  it("brings no outer margin of its own", () => {
    const { container } = renderFields();
    expect(instance(container.firstElementChild, HTMLElement).className).not.toMatch(
      /(^|\s)-?m[tby]?-/,
    );
  });

  it("keeps the picked weekdays after the form's action ends", async () => {
    const user = userEvent.setup();
    renderStaff(
      <form action={async () => {}}>
        <RepeatFields startDate="2026-08-21" weekdayNames={WEEKDAYS} />
        <button type="submit">Send</button>
      </form>,
    );
    await user.selectOptions(screen.getByLabelText(staff("schedule.builder.howOftenLabel")), "1");
    await user.click(screen.getByRole("checkbox", { name: "Monday" }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByLabelText(staff("schedule.builder.howOftenLabel"))).toHaveValue("1");
    expect(screen.getByRole("checkbox", { name: "Monday" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Friday" })).toBeChecked();
  });
});
