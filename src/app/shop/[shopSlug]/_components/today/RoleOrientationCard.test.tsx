// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { orientationTourText } from "@/i18n/orientation-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import { rendersFlush } from "@/test/button-flush";
import { RoleOrientationCard, RoleOrientationLine } from "./RoleOrientationCard";

afterEach(() => {
  cleanup();
});

const t = staffTranslator("en-US");
const tour = orientationTourText(t, "owner");

const dismissAction = async () => {};

describe("RoleOrientationCard", () => {
  it("renders the full quiet-day card: heading, role pointer, tour link, dismissal", () => {
    render(
      <RoleOrientationCard
        tourHref="/shop/blue-mantis/schedule/board"
        dismissAction={dismissAction}
        tour={tour}
        t={t}
      />,
    );

    expect(
      screen.getByRole("heading", { name: t("shopHome.orientation.heading") }),
    ).toBeInTheDocument();
    expect(screen.getByText(t("shopHome.orientation.roles.owner.title"))).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: t("shopHome.orientation.roles.owner.tryThis") }),
    ).toHaveAttribute("href", "/shop/blue-mantis/schedule/board");
    expect(screen.getByRole("button", { name: "Got it" })).toBeInTheDocument();
    // No emoji on a staff surface: the lightbulb that led both forms is gone and the words carry it
    // (ADR 20260827-clearwater-surface-language).
    expect(document.body.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe("RoleOrientationLine", () => {
  it("keeps the pointer link and the same dismissal in one line, with no card heading", () => {
    // The busy-day form: same copy keys, no section heading — the queue below
    // it is the page's one idea, and this must never out-rank it.
    render(
      <RoleOrientationLine
        tourHref="/shop/blue-mantis/schedule/board"
        dismissAction={dismissAction}
        tour={tour}
        t={t}
      />,
    );

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: t("shopHome.orientation.roles.owner.tryThis") }),
    ).toHaveAttribute("href", "/shop/blue-mantis/schedule/board");
    // On a phone "Got it" wraps to a line of its own, where it sat 12px inside
    // the sentence above it (pixel probe, STAFF-DAY-1-17, K-06).
    expect(rendersFlush(screen.getByRole("button", { name: "Got it" }), "ghost", "sm")).toBe(true);
    // No emoji on a staff surface: the lightbulb that led both forms is gone and the words carry it
    // (ADR 20260827-clearwater-surface-language).
    expect(document.body.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
