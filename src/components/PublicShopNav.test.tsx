// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { navigateTo } from "@/test/client-navigation";
import { activeNavIndex, PublicShopNav, type PublicShopNavItem } from "./PublicShopNav";

beforeEach(() => navigateTo("/s/blue-mantis"));

afterEach(cleanup);

const ITEMS: PublicShopNavItem[] = [
  { href: "/s/blue-mantis", label: "Schedule" },
  { href: "/s/blue-mantis/courses", label: "Courses" },
];

describe("activeNavIndex", () => {
  it("marks the schedule on the schedule itself", () => {
    expect(activeNavIndex("/s/blue-mantis", ITEMS)).toBe(0);
  });

  it("keeps a departure's booking page under the schedule it was found on", () => {
    expect(activeNavIndex("/s/blue-mantis/trips/abc-123", ITEMS)).toBe(0);
  });

  it("prefers the longer match, so a course page is Courses and not the schedule", () => {
    // The bug a plain prefix test would ship: every public path starts with
    // the schedule's own href.
    expect(activeNavIndex("/s/blue-mantis/courses", ITEMS)).toBe(1);
    expect(activeNavIndex("/s/blue-mantis/courses/open-water-diver", ITEMS)).toBe(1);
    expect(activeNavIndex("/s/blue-mantis/courses/advanced-open-water-diver", ITEMS)).toBe(1);
  });

  it("never lights up another shop's tab on a sibling slug", () => {
    // "/s/blue-mantis-north" starts with "/s/blue-mantis" as a *string*; the
    // segment boundary is what stops it.
    expect(activeNavIndex("/s/blue-mantis-north", ITEMS)).toBe(-1);
  });

  it("reports no match rather than guessing when nothing fits", () => {
    expect(activeNavIndex("/s/other-shop", ITEMS)).toBe(-1);
  });
});

describe("PublicShopNav", () => {
  it("keeps a related control after the destination links without changing the active page", () => {
    navigateTo("/s/blue-mantis/courses");
    render(
      <PublicShopNav
        ariaLabel="Shop pages"
        items={ITEMS}
        action={<button type="button">Change language</button>}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Shop pages" });
    const language = screen.getByRole("button", { name: "Change language" });
    expect(nav.contains(language)).toBe(true);
    expect(language.closest("li")).toBe(nav.querySelector("li:last-child"));
    expect(screen.getByRole("link", { name: "Courses" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Schedule" })).not.toHaveAttribute("aria-current");
    expect(nav.querySelectorAll("a")).toHaveLength(2);
  });
  it("gives exactly one link aria-current, on the page being read", () => {
    navigateTo("/s/blue-mantis/courses/open-water-diver");
    render(<PublicShopNav ariaLabel="Shop pages" items={ITEMS} />);

    expect(screen.getByRole("link", { name: "Courses" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Schedule" })).not.toHaveAttribute("aria-current");
  });

  it("keeps every destination label at 16px, at every width", () => {
    // Design principle 2 counts a control's own label as critical text with a
    // 16px floor, and `check:critical-text` already holds the staff dock to it.
    // This shipped as `text-sm sm:text-base` behind a comment arguing that
    // navigation is not critical text, which is an argument against a written
    // rule rather than a way of changing one. The pixels came out of padding
    // instead, so the responsive halves that remain are `px-*`, never `text-*`.
    navigateTo("/s/blue-mantis");
    render(<PublicShopNav ariaLabel="Shop pages" items={ITEMS} />);

    for (const label of ["Schedule", "Courses"]) {
      const link = screen.getByRole("link", { name: label });
      expect(link.className).toContain("text-base");
      expect(link.className).not.toMatch(/(?:^|\s|:)text-sm\b/);
      // The 44px target the dock test asks for, still bought separately from
      // the type size.
      expect(link.className).toContain("min-h-11");
    }
  });

  it("renders only the destinations it was handed — no Courses tab for a shop with none", () => {
    navigateTo("/s/blue-mantis");
    render(<PublicShopNav ariaLabel="Shop pages" items={[ITEMS[0]]} />);

    expect(screen.getByRole("navigation", { name: "Shop pages" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Schedule" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Courses" })).toBeNull();
  });

  it("keeps every tab on a phone, three of them included", () => {
    // The shop's name has its own line above the tabs below `sm` (issue
    // #2303), so nothing folds into it and no tab is hidden at any width.
    navigateTo("/s/blue-mantis");
    const three = [...ITEMS, { href: "/s/blue-mantis/packages", label: "Packages" }];
    render(<PublicShopNav ariaLabel="Shop pages" items={three} />);

    for (const label of ["Schedule", "Courses", "Packages"]) {
      const item = screen.getByRole("link", { name: label }).closest("li");
      expect(item?.className).toBe("");
    }
  });

  it("keeps both tabs on a phone while there are only two", () => {
    navigateTo("/s/blue-mantis");
    render(<PublicShopNav ariaLabel="Shop pages" items={ITEMS} />);

    expect(screen.getByRole("link", { name: "Schedule" }).closest("li")?.className).toBe("");
  });
});
