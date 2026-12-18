// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { navigateTo } from "@/test/client-navigation";
import { ShopPageHeader } from "./ShopPageHeader";

beforeEach(() => navigateTo("/shop/blue-mantis/settings/team"));

afterEach(cleanup);

describe("ShopPageHeader's eyebrow (issue #2748)", () => {
  it("links to the parent the URL names, with no href from the page", () => {
    navigateTo("/shop/blue-mantis/settings/team");
    render(<ShopPageHeader eyebrow="Settings" title="Team" />);
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/settings",
    );
  });

  it("stands unlinked at depth 1", () => {
    navigateTo("/shop/blue-mantis/divers");
    render(<ShopPageHeader eyebrow="Shop" title="Divers" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Shop")).toBeInTheDocument();
  });

  it("goes where returnTo says when a query opened the page from elsewhere", () => {
    navigateTo("/shop/blue-mantis/divers");
    render(
      <ShopPageHeader
        eyebrow="Trip"
        returnTo="/shop/blue-mantis/trips/t-1#add-diver"
        title="New"
      />,
    );
    expect(screen.getByRole("link", { name: "Trip" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/trips/t-1#add-diver",
    );
  });

  it("has no way up on an embedded page", () => {
    navigateTo("/s/blue-mantis/trips/t-1");
    render(<ShopPageHeader eyebrow="Blue Mantis" returnTo={null} title="Reef" />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
