// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tapTargetLinkClass } from "@/components/ui/button";
import { navigateTo } from "@/test/client-navigation";
import { instance } from "@/test/narrow";

beforeEach(() => navigateTo("/s/blue-mantis"));

const { PublicStaffPreviewBar } = await import("./PublicStaffPreviewBar");

afterEach(cleanup);

/**
 * **The staff bar over a shop's public pages**. With no padding the box was the bar's whole height:
 * from `sm` the ring's top band sat off the page and its bottom band crossed the bar's border into
 * the sticky chrome under it.
 */
const WORDS = {
  short: "Divers see this page.",
  long: "You work here. This is the page divers see.",
  board: "Open the board",
};

function staffBar() {
  cleanup();
  render(
    <PublicStaffPreviewBar shopSlug="blue-mantis" board={WORDS.board} manage="Manage this trip">
      <span>{WORDS.short}</span>
    </PublicStaffPreviewBar>,
  );
  const link = screen.getByRole("link", { name: WORDS.board });
  const row = instance(link.parentElement, HTMLElement);
  const sentence = instance(screen.getByText(WORDS.short).parentElement, HTMLElement);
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
    // `gap-2` was the column gap too.
    expect(spacing(row(), "gap-x")).toBeGreaterThanOrEqual(RING);
  });

  it("keeps the link's ring off the sentence if they wrap from `sm` up", () => {
    expect(spacing(row(), "gap-y")).toBeGreaterThanOrEqual(RING);
  });

  it("holds a phone's bar to one row, the short sentence beside the link", () => {
    // The long sentence would wrap and drop the link under it, three lines over every public page.
    expect(row()).not.toContain("flex-wrap");
    expect(row()).toContain("sm:flex-wrap");
    expect(staffBar().sentence).toContainElement(screen.getByText(WORDS.short));
    expect(screen.getByText(WORDS.short)).toHaveClass("sm:hidden");
    expect(screen.getByText(WORDS.long)).toHaveClass("max-sm:hidden");
    expect(sentence()).toContain("sm:min-h-11");
    expect(sentence()).not.toContain("min-h-11");
  });
});
