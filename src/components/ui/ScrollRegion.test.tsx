// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ScrollRegion } from "./ScrollRegion";

afterEach(cleanup);

it("is a named stop for the keyboard", () => {
  render(<ScrollRegion label="Week board">rows</ScrollRegion>);
  expect(screen.getByRole("region", { name: "Week board" })).toHaveAttribute("tabindex", "0");
});

it("can be the list itself", () => {
  render(
    <ScrollRegion as="ul" label="Boats">
      <li>Reef Runner</li>
    </ScrollRegion>,
  );
  expect(screen.getByRole("list", { name: "Boats" })).toHaveAttribute("tabindex", "0");
});
