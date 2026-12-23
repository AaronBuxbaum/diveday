// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { NonBoatAlternativesPicker } from "./NonBoatAlternativesPicker";

afterEach(cleanup);

const copy = {
  title: "Prioritize shore or pool departures (optional)",
  limit: "Three selected. Clear a choice to select another.",
};
const options = [1, 2, 3, 4].map((number) => ({
  id: String(number),
  title: `Pool ${number}`,
  when: "Tomorrow",
  kind: "Pool diving",
}));

describe("non-boat alternative selection", () => {
  it("starts unselected and caps preference choices without blocking cancellation", () => {
    const { container } = renderStaff(<NonBoatAlternativesPicker options={options} />);
    fireEvent.click(screen.getByText(copy.title));
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.every((box) => !instance(box, HTMLInputElement).checked)).toBe(true);
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);
    fireEvent.click(checkboxes[2]);
    expect(checkboxes[3]).toBeDisabled();
    expect(screen.getByText(copy.limit)).toBeVisible();
    expect(container.querySelectorAll('input[name="alternativeTripId"]:checked')).toHaveLength(3);
    fireEvent.click(checkboxes[0]);
    expect(checkboxes[3]).not.toBeDisabled();
  });
  it("does not add an empty optional chooser", () => {
    const { container } = renderStaff(<NonBoatAlternativesPicker options={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
