// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { instance } from "@/test/narrow";
import { DisclosureCaret, type DisclosureCaretDirection } from "./DisclosureCaret";

afterEach(cleanup);

function caret(direction?: DisclosureCaretDirection, className?: string) {
  const { container } = render(<DisclosureCaret direction={direction} className={className} />);
  return instance(container.querySelector("svg"), SVGElement);
}

describe("DisclosureCaret", () => {
  it("is decoration, hidden from assistive tech", () => {
    expect(caret()).toHaveAttribute("aria-hidden", "true");
  });

  it("points right unless told otherwise, and draws down differently", () => {
    const fallback = caret().outerHTML;
    expect(caret("right").outerHTML).toBe(fallback);
    expect(caret("down").outerHTML).not.toBe(fallback);
  });

  it("keeps the caller's class beside its own box, which a flex row may not shrink", () => {
    expect(caret("right", "rotate-180")).toHaveClass("rotate-180", "shrink-0");
  });
});
