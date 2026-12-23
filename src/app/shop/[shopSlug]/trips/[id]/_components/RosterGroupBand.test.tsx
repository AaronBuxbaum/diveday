// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { instance } from "@/test/narrow";
import { RosterGroupBand } from "./RosterGroupBand";

afterEach(cleanup);

describe("RosterGroupBand", () => {
  it("draws a band as the group's rule and its heading, with what it carries beside", () => {
    const { container } = render(
      <RosterGroupBand id="g" label="Ready · 2">
        <span>2 aboard</span>
      </RosterGroupBand>,
    );
    const band = container.querySelector("#g");
    expect(band).toHaveClass("border-t", "first:border-t-0", "scroll-mt-24");
    expect(
      within(instance(band, HTMLElement)).getByRole("heading", { name: "Ready · 2" }),
    ).toBeTruthy();
    expect(screen.getByText("2 aboard")).toBeTruthy();
  });
});
