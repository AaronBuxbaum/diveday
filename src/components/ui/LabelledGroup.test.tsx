// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LabelledGroup } from "./LabelledGroup";

afterEach(cleanup);

it("names its controls as one set", () => {
  render(
    <LabelledGroup aria-label="Seats" className="flex">
      <button type="button">Add</button>
    </LabelledGroup>,
  );
  const group = screen.getByRole("group", { name: "Seats" });
  expect(group).toHaveClass("flex");
  expect(group).toContainElement(screen.getByRole("button", { name: "Add" }));
});
