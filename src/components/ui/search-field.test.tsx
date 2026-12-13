// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SearchField } from "./search-field";

afterEach(cleanup);

describe("SearchField", () => {
  it("is a named searchbox with the magnifier inset and no caption or button", () => {
    const { container } = render(
      <SearchField id="site-search" name="q" label="Find a site" placeholder="Name or location" />,
    );
    const box = screen.getByRole("searchbox", { name: "Find a site" });
    // The name is there for a screen reader and nowhere else: the glyph and
    // the placeholder already say "search" to a sighted reader.
    expect(screen.getByText("Find a site")).toHaveClass("sr-only");
    expect(box).toHaveAttribute("type", "search");
    expect(box).toHaveClass("ps-9");
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("passes every native prop through, so a surface never spells the box by hand", () => {
    render(
      <SearchField
        id="orders-search"
        name="q"
        label="Search orders"
        defaultValue="reef"
        data-hydrated="true"
      />,
    );
    const box = screen.getByRole("searchbox", { name: "Search orders" });
    expect(box).toHaveValue("reef");
    expect(box).toHaveAttribute("data-hydrated", "true");
    expect(box).toHaveAttribute("name", "q");
  });

  it("stands at the one 48px control height, level with an md button", () => {
    render(<SearchField id="orders-search" label="Search orders" />);
    const box = screen.getByRole("searchbox", { name: "Search orders" });
    expect(box).toHaveClass("min-h-12", "ps-9");
    expect(box).not.toHaveClass("min-h-11");
  });
});
