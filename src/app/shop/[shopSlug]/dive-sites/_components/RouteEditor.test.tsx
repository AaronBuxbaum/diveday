// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buttonClass } from "@/components/ui/button";
import { staffTranslator } from "@/i18n/staff-messages";
import { instances } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { RouteEditor } from "./RouteEditor";

afterEach(cleanup);

const t = staffTranslator("en-US");
const copy = {
  undo: t("diveSites.form.route.undo"),
  clear: t("diveSites.form.route.clear"),
  zoomIn: t("diveSites.form.route.zoomIn"),
};

const POINTS = [
  { x: 20, y: 30 },
  { x: 45, y: 70 },
  { x: 60, y: 55 },
  { x: 80, y: 40 },
];

function renderEditor(points = POINTS) {
  return renderStaff(
    <RouteEditor
      initialPoints={points}
      initialLabel=""
      initialNote=""
      initialZoom={15}
      latitude={25.0106}
      longitude={-80.3764}
    />,
  );
}

/** **A waypoint is a dot**. */
describe("RouteEditor's waypoints", () => {
  it("draws no circle in the stretched box, and every waypoint as a round dot", () => {
    const { container } = renderEditor();
    const stretched = container.querySelector('svg[preserveAspectRatio="none"]');
    expect(stretched?.querySelector("path")).not.toBeNull();
    expect(stretched?.querySelector("circle")).toBeNull();
    const dots = instances(container.querySelectorAll("span.rounded-full"), HTMLElement);
    expect(dots).toHaveLength(POINTS.length);
    for (const [index, dot] of dots.entries()) {
      // One size for both sides: a `size-*`, never a width and a height apart.
      expect([...dot.classList].filter((token) => /^(size|w|h)-/.test(token))).toEqual([
        "size-3.5",
      ]);
      expect(dot).toHaveStyle({ left: `${POINTS[index].x}%`, top: `${POINTS[index].y}%` });
      expect(dot).toHaveAttribute("aria-hidden", "true");
      expect(dot).toHaveClass("pointer-events-none");
    }
    // The start, the finish and the ones between, told apart as they were.
    expect(dots[0]).toHaveClass("bg-primary");
    expect(dots[1]).toHaveClass("bg-surface");
    expect(dots[dots.length - 1]).toHaveClass("bg-accent");
  });
});

/** **The route toolbar wraps as two groups, both at the row's end**. */
describe("RouteEditor's toolbar", () => {
  it("wraps Undo point and Clear route together, to the same end as Zoom", () => {
    renderEditor();
    const undo = screen.getByRole("button", { name: copy.undo });
    const clear = screen.getByRole("button", { name: copy.clear });
    const zoomIn = screen.getByRole("button", { name: copy.zoomIn });
    const pair = undo.parentElement;
    expect(clear.parentElement).toBe(pair);
    expect(pair?.children).toHaveLength(2);
    expect(zoomIn.parentElement).not.toBe(pair);
    const row = pair?.parentElement;
    expect(zoomIn.parentElement?.parentElement).toBe(row);
    // A wrapped line with no status on it ends where the first line does.
    expect(row).toHaveClass("flex-wrap", "justify-end");
    expect(
      screen.getByText(t("diveSites.form.route.status.some", { count: POINTS.length }))
        .parentElement,
    ).toBe(row);
  });

  it("sets Clear route's label on the column's edge: a flush quiet button", () => {
    renderEditor();
    const clear = screen.getByRole("button", { name: copy.clear });
    // The contract, not its spelling: how much room a flush fill keeps is
    // button.ts's to say, and a hand-written outdent would not match it.
    expect(clear.className).toBe(buttonClass({ variant: "ghost", size: "sm", flush: true }));
    expect(clear.className).not.toBe(buttonClass({ variant: "ghost", size: "sm" }));
  });
});
