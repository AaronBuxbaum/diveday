// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChromeBar } from "./ChromeBar";

afterEach(cleanup);

/** The marks `globals.css` looks for on the bar; `chrome.test.ts` holds the rules that read them. */
describe("the chrome bar's marks", () => {
  it("carries the marker the scroll padding asks the document for", () => {
    render(<ChromeBar leading="Blue Mantis Divers" />);
    expect(screen.getByRole("banner")).toHaveAttribute("data-chrome-bar");
  });

  it("marks itself stacked only when its caller says so", () => {
    const { rerender } = render(<ChromeBar leading="Blue Mantis Divers" />);
    expect(screen.getByRole("banner")).not.toHaveAttribute("data-chrome-stacked");
    rerender(<ChromeBar leading="Blue Mantis Divers" stackedOnPhone />);
    expect(screen.getByRole("banner")).toHaveAttribute("data-chrome-stacked");
  });
});
