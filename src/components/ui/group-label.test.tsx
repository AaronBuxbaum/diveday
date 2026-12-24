// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GroupLabel, type GroupLabelTone } from "./group-label";

afterEach(cleanup);

const TONES: GroupLabelTone[] = ["muted", "primary", "success", "warning", "danger"];

const inks = (element: Element) =>
  [...element.classList].filter((name) =>
    /^text-(muted|primary|success|warning|danger)/.test(name),
  );

describe("GroupLabel", () => {
  it("is a paragraph, or the heading the page's structure asks for", () => {
    render(<GroupLabel>Boats</GroupLabel>);
    expect(screen.getByText("Boats").tagName).toBe("P");
    cleanup();
    render(
      <GroupLabel as="h3" id="boats" className="scroll-mt-4">
        Boats
      </GroupLabel>,
    );
    const heading = screen.getByRole("heading", { level: 3, name: "Boats" });
    expect(heading).toHaveAttribute("id", "boats");
    expect(heading).toHaveClass("scroll-mt-4");
  });

  it("keeps the group's facts beside the label, out of its name", () => {
    render(
      <GroupLabel as="h2" meta="3 orders">
        Today
      </GroupLabel>,
    );
    const heading = screen.getByRole("heading", { name: "Today" });
    expect(screen.getByText("3 orders").parentElement).toBe(heading.parentElement);
  });

  it("gives each tone exactly one ink of its own, quiet by default", () => {
    const seen = TONES.map((tone) => {
      render(<GroupLabel tone={tone}>{tone}</GroupLabel>);
      return inks(screen.getByText(tone));
    });
    expect(seen.map((list) => list.length)).toEqual(TONES.map(() => 1));
    expect(new Set(seen.flat()).size).toBe(TONES.length);
    render(<GroupLabel>plain</GroupLabel>);
    expect(inks(screen.getByText("plain"))).toEqual(seen[0]);
  });
});
