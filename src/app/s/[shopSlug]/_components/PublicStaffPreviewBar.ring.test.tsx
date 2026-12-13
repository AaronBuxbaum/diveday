// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tapTargetLinkClass } from "@/components/ui/button";

vi.mock("next/navigation", () => ({ usePathname: () => "/s/blue-mantis" }));

const { PublicStaffPreviewBar } = await import("./PublicStaffPreviewBar");

afterEach(cleanup);

/**
 * **The staff bar over a shop's public pages** ("You work here. … Open the
 * board", pixel-craft K-272). Rendering it needs a signed-in staffer on a live
 * shop around it; the bar itself renders alone. What it pins is its arithmetic.
 *
 * The link is a 44px target (`tapTargetLinkClass`), and its focus ring draws
 * 5px outside that box (3px at a 2px offset). For a staffer on their own live
 * shop no demo banner renders, so the bar is the first thing on the page.
 * With no padding the box was the bar's whole height: from `sm` the ring's
 * top band sat off the page and its bottom band crossed the bar's border into
 * the sticky chrome under it.
 */
const WORDS = { short: "⟨short⟩", long: "⟨long⟩", board: "⟨board⟩", manage: "⟨manage⟩" };

function staffBar() {
  cleanup();
  render(<PublicStaffPreviewBar shopSlug="blue-mantis" words={WORDS} />);
  const link = screen.getByRole("link", { name: WORDS.board });
  const row = link.parentElement as HTMLElement;
  const sentence = screen.getByText(WORDS.short).parentElement as HTMLElement;
  return { link, row, sentence };
}

const tokens = (element: HTMLElement) => element.className.split(/\s+/);

/** A spacing token's size in px, or null when the bar has none of that kind. */
function spacing(tokens: string[], utility: string): number | null {
  const token = tokens.find((candidate) => candidate.startsWith(`${utility}-`));
  return token ? Number(token.slice(utility.length + 1)) * 4 : null;
}

const RING = 5;

describe("the public staff bar", () => {
  const row = () => tokens(staffBar().row);
  const sentence = () => tokens(staffBar().sentence);

  it("makes the link a 44px target", () => {
    expect(tokens(staffBar().link)).toEqual(
      expect.arrayContaining(tapTargetLinkClass.split(/\s+/)),
    );
    expect(tapTargetLinkClass).toContain("min-h-11");
  });

  it("keeps the link's whole ring inside the bar, above and below", () => {
    // From `sm` that is 6 + 44 + 6, the 56px of the chrome bar under it.
    expect(spacing(row(), "py")).toBeGreaterThanOrEqual(RING);
  });

  it("keeps the link's ring off the sentence when they share a row", () => {
    // `gap-2` was the column gap too. Dropping it put the two 0 to 7px apart
    // at 410 to 417px wide, 2px at 412, before they wrap.
    expect(spacing(row(), "gap-x")).toBeGreaterThanOrEqual(RING);
  });

  it("keeps the link's ring off the sentence if they wrap from `sm` up", () => {
    expect(spacing(row(), "gap-y")).toBeGreaterThanOrEqual(RING);
  });

  it("holds a phone's bar to one row, the short sentence beside the link", () => {
    // Phone text density pass: the long sentence wrapped and the link fell
    // under it, three lines over every public page. Below `sm` the row does
    // not wrap and says the short spelling; the row's items-center sets the
    // sentence level with the 44px link, so the sentence needs no floor.
    expect(row()).not.toContain("flex-wrap");
    expect(row()).toContain("sm:flex-wrap");
    expect(staffBar().sentence).toContainElement(screen.getByText(WORDS.short));
    expect(screen.getByText(WORDS.short)).toHaveClass("sm:hidden");
    expect(screen.getByText(WORDS.long)).toHaveClass("max-sm:hidden");
    expect(sentence()).toContain("sm:min-h-11");
    expect(sentence()).not.toContain("min-h-11");
  });
});
