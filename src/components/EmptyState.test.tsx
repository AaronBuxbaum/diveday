// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EmptyState } from "./EmptyState";

afterEach(cleanup);

/**
 * **The shape, pinned** — because the thing that went wrong here was not a bug
 * in the component, it was the absence of one. `EmptyState`'s whole API was
 * `children`, so 46 call sites invented 46 anatomies and twenty of them were a
 * single muted sentence with no heading at all: `docs/design/brand.md`'s "No
 * records found" wearing a nicer border.
 */
describe("EmptyState", () => {
  it("renders the teaching line as a heading, at h2 by default", () => {
    render(<EmptyState title="No trips yet" />);
    expect(screen.getByRole("heading", { level: 2, name: "No trips yet" })).toBeInTheDocument();
  });

  /**
   * The level is document structure, not style: a card nested inside a section
   * that already has an `h2` needs an `h3`, which the component cannot work out
   * for itself. Same arrangement as `SectionCard`'s `titleAs`.
   */
  it("takes h3 for a card inside a section that already has a heading", () => {
    render(<EmptyState titleAs="h3" title="No divers on this boat" />);
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("No divers on this boat");
  });

  it("renders nothing for the optional slots when they are absent", () => {
    const { container } = render(<EmptyState title="Nothing yet" icon={false} />);
    // Title only: no stray paragraph, no empty action row to space around.
    expect(container.querySelectorAll("p")).toHaveLength(0);
    expect(container.querySelectorAll("svg")).toHaveLength(0);
  });

  /**
   * A card inside a card casts no shadow of its own (docs/design/pixel-craft.md,
   * class 6). The Crew card's "nobody assigned yet" box painted `bg-surface
   * shadow-bed` on the card's own white, so a 30px shadow faded out under its
   * dashed border onto the panel it sits in.
   */
  it("draws a nested card as the dashed outline alone, with no fill or bed shadow", () => {
    const { container } = render(<EmptyState title="Nobody assigned yet" icon={false} nested />);
    const card = container.firstElementChild;
    expect(card).toHaveClass("border-dashed", "bg-transparent");
    expect(card).not.toHaveClass("shadow-bed");
    expect(card).not.toHaveClass("bg-surface");
  });

  it("stands a page-level card on the bed, as every panel does", () => {
    const { container } = render(<EmptyState title="No trips yet" />);
    expect(container.firstElementChild).toHaveClass("bg-surface", "shadow-bed", "border-dashed");
  });

  /**
   * The bubbles fill their box (see the glyph's own test), so the box is
   * sized to the ink: 28px holds the same 24px of bubbles the old 40px box
   * drew, with 2px above them instead of 8px. That is what keeps the panel's
   * top air (border to bubbles) level with its bottom air (button to border)
   * rather than 7px heavier (pixel-craft K-70).
   */
  it("draws the bubbles in a box sized to their ink", () => {
    const { container } = render(<EmptyState title="Nothing yet" />);
    const glyph = container.querySelector("svg");
    expect(glyph).toHaveClass("size-7");
    expect(glyph).not.toHaveClass("size-10");
  });

  it("carries a body and an action when there is something to say and somewhere to go", () => {
    render(
      <EmptyState
        title="No trips yet"
        body="Schedule your first charter."
        action={<a href="/board">Open the board</a>}
      />,
    );
    expect(screen.getByText("Schedule your first charter.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the board" })).toBeInTheDocument();
  });

  it("wraps its body so no word is left alone on the last line", () => {
    // The schedule builder's empty board left "booking." alone on a second
    // line of its centred body at 1280 (docs/design/pixel-craft.md, class 8).
    render(<EmptyState title="No trips yet" body="Put a departure on the board." />);
    expect(screen.getByText("Put a departure on the board.")).toHaveClass("text-pretty");
  });

  /**
   * One card is its section's accessible name, which is the only reason the id
   * is exposed at all — the day spine's `aria-labelledby="queue-heading"`.
   */
  it("lends its heading an id for a section that names itself by it", () => {
    render(<EmptyState titleId="queue-heading" title="Nothing waiting" />);
    expect(screen.getByRole("heading", { name: "Nothing waiting" })).toHaveAttribute(
      "id",
      "queue-heading",
    );
  });
});
