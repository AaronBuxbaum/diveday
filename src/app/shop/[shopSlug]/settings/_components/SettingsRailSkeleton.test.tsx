// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { navigateTo } from "@/test/client-navigation";
import { SETTINGS_GROUPS, SETTINGS_RAIL_ROWS } from "../settings-groups";
import { SettingsRail } from "./SettingsRail";
import { SettingsRailSkeleton } from "./SettingsRailSkeleton";

beforeEach(() => navigateTo("/shop/blue-mantis/settings/team"));

afterEach(cleanup);

/** The rail as an owner sees it: every group, every row. */
function renderRail() {
  render(
    <SettingsRail
      groups={SETTINGS_GROUPS.map((group) => ({
        id: group.id,
        label: group.id,
        rows: SETTINGS_RAIL_ROWS.filter((row) => row.group === group.id),
      }))}
      labels={Object.fromEntries(SETTINGS_RAIL_ROWS.map((row) => [row.id, row.id]))}
      shopBasePath="/shop/blue-mantis"
      ariaLabel="Settings sections"
      restLabel="Everything else"
    />,
  );
  return screen.getByRole("navigation", { name: "Settings sections" });
}

const classes = (element: Element | null | undefined) => [...(element?.classList ?? [])];

/** **The rail's skeleton is drawn from the rail's own numbers**. */
describe("the settings rail's loading skeleton", () => {
  it("stands in the full-width phone bar and desktop rail", () => {
    const column = render(<SettingsRailSkeleton />).container.firstElementChild;
    const nav = renderRail();
    for (const name of ["w-full", "lg:block", "lg:w-[264px]", "lg:shrink-0"]) {
      expect(nav).toHaveClass(name);
      expect(column).toHaveClass(name);
    }
    expect(column).toHaveAttribute("aria-hidden", "true");
  });

  it("frames its groups as the rail's scroll box does", () => {
    const frame = render(<SettingsRailSkeleton />).container.firstElementChild?.firstElementChild;
    const scroller = renderRail().querySelector("[data-settings-rail-scroller]");
    // Everything that pins the rail; the skeleton does not scroll, so it clips instead.
    const geometry = classes(scroller).filter(
      (name) =>
        ![
          "overflow-x-auto",
          "overscroll-x-contain",
          "overflow-y-hidden",
          "lg:overflow-x-hidden",
          "lg:overflow-y-auto",
          "hidden",
          "lg:block",
        ].includes(name),
    );
    expect(geometry).toEqual(expect.arrayContaining(["lg:sticky", "lg:pe-2"]));
    expect(frame).toHaveClass(...geometry);
    // What places the first label and spaces the groups sits inside the box,
    // on what it scrolls, so a stuck label meets the box's top (K-221).
    const content = classes(scroller?.firstElementChild);
    expect(content).toEqual(expect.arrayContaining(["flex", "py-2", "lg:py-6", "lg:space-y-5"]));
    expect(scroller).not.toHaveClass("py-6");
    expect(frame?.firstElementChild).toHaveClass(...content);
    expect(frame?.firstElementChild).not.toHaveClass("py-10");
    expect(frame?.firstElementChild).not.toHaveClass("space-y-6");
  });

  it("draws each group's label in the label's box and each row in the row's box", () => {
    const frame = render(<SettingsRailSkeleton />).container.firstElementChild?.firstElementChild;
    const groups = [...(frame?.firstElementChild?.children ?? [])];
    const nav = renderRail();
    const label = nav.querySelector(`#settings-rail-${SETTINGS_GROUPS[0].id}`);
    const words = label?.querySelector(":scope > span");
    const row = nav.querySelector("a");

    // Basics with as many rows as the rail draws, then the one closed "Everything else" row.
    expect(groups).toHaveLength(2);
    expect(groups[1]).toHaveClass("min-h-11", "px-3", "py-2");
    groups.slice(0, 1).forEach((group, index) => {
      const [labelBox, ...rows] = [...group.children];
      // The label: 8px above the rows, a 24px box of a 16px line in `py-1`.
      expect(label).toHaveClass("mb-2");
      expect(labelBox).toHaveClass("mb-2");
      const labelWords = labelBox?.firstElementChild;
      expect(classes(labelWords)).toEqual(expect.arrayContaining(classes(words)));
      expect(labelWords?.firstElementChild, "a bar the height of a text-xs line").toHaveClass(
        "h-4",
      );
      // The rows: the rail row's own 44px box, around a bar a text-sm line tall.
      expect(rows).toHaveLength(
        SETTINGS_RAIL_ROWS.filter((railRow) => railRow.group === SETTINGS_GROUPS[index]?.id).length,
      );
      for (const skeletonRow of rows) {
        for (const name of ["flex", "min-h-11", "items-center", "px-3", "py-2"]) {
          expect(row).toHaveClass(name);
          expect(skeletonRow).toHaveClass(name);
        }
        expect(skeletonRow).not.toHaveClass("h-4");
        expect(skeletonRow.firstElementChild).toHaveClass("h-5");
      }
    });
  });
});
