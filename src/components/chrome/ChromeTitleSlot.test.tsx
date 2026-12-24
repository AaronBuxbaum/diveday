// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChromeTitleSlot } from "./ChromeTitleSlot";
import { FoldedPageTitle } from "./FoldedPageTitle";

afterEach(cleanup);

/**
 * The slot's half of issue #2036: it says it may be written to only once it is
 * React's own, which is the mark `FoldedPageTitle` waits for.
 */
describe("ChromeTitleSlot", () => {
  it("marks itself ready once mounted, and the page's title lands in it", async () => {
    const { container, findByText } = render(
      <>
        <ChromeTitleSlot />
        <FoldedPageTitle title="Gear" />
      </>,
    );
    const slot = container.querySelector("[data-chrome-title-slot]");
    expect(slot?.hasAttribute("data-chrome-title-ready")).toBe(true);
    expect(await findByText("Gear")).toBe(slot);
  });

  it("hides the label from assistive technology, so the words are not announced twice", () => {
    const { container } = render(<ChromeTitleSlot />);
    expect(container.querySelector("[data-chrome-title-slot]")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  /**
   * The folded title replaces the shop's name beside the same mark, so it sits
   * on the name's line box: 24px, the name's 16px at the body's 1.5. The row
   * centres both boxes on the mark, and where a box's top lands decides the
   * pixel row its baseline snaps to. The name's 24px box starts on a half
   * pixel; the title's own line box — 17px with `leading-none`, and 25.5px
   * inherited once that went (17px × 1.5) — started on a whole one, and its
   * cap sat 1px above the mark's centre and the name's (21–32 against 22–33,
   * chrome-folded-title at 390): the word stepped up as the two cross-faded.
   * Measured in the browser, every even line box (24, 26, 28px) lands the cap
   * on 22–33 and every other one on 21–32; the name's own 24px is the one
   * that says why.
   */
  it("sets the folded label on the shop name's own 24px line box", () => {
    const { container } = render(<ChromeTitleSlot />);
    const slot = container.querySelector("[data-chrome-title-slot]");
    expect(slot?.className.match(/\bleading-[\w[\].-]+/g)).toEqual(["leading-6"]);
  });
});
