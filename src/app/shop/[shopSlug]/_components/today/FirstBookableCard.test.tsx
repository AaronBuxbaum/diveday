// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FirstBookableCard } from "./FirstBookableCard";

afterEach(cleanup);

const COPY = {
  heading: "Two-Tank Reef is on the board",
  body: "Divers can book it now.",
  linkLabel: "Your public schedule",
  copy: "Copy link",
  copied: "Copied",
  copyFailed: "Couldn’t copy",
  viewAsDiver: "See it the way your divers will",
};

function renderCard() {
  return render(
    <FirstBookableCard
      scheduleUrl="https://diveday.example/s/blue-mantis"
      scheduleHref="/s/blue-mantis"
      copy={COPY}
    />,
  );
}

describe("the first-bookable card", () => {
  /** **It stands off the spine by the spine's own gap**. */
  it("leaves the spine's 40px under it", () => {
    renderCard();
    const card = screen.getByRole("region", { name: COPY.heading });
    expect(card).toHaveClass("mb-10");
    expect(card).not.toHaveClass("mb-6");
  });

  /** **The way to the public page is a thumb's target without being a taller line**. */
  it("gives the view-as-diver link a 44px target on a 20px line", () => {
    renderCard();
    const link = screen.getByRole("link", { name: COPY.viewAsDiver });
    expect(link).toHaveAttribute("href", "/s/blue-mantis");
    expect(link).toHaveClass("inline-flex", "min-h-11", "items-center");
    expect(link.parentElement).toHaveClass("flex", "h-5", "items-center");
  });

  /** **Its focus ring clears the link panel above it**. */
  it("stands the link's line far enough off the panel for its ring", () => {
    renderCard();
    const line = screen.getByRole("link", { name: COPY.viewAsDiver }).parentElement;
    expect(line).toHaveClass("mt-5");
    expect(line).not.toHaveClass("mt-3");
  });
});
