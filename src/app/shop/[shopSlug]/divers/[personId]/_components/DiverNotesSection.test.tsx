// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tapTargetLinkClass } from "@/components/ui/button";
import { staffTranslator } from "@/i18n/staff-messages";
import { DiverNotesSection } from "./DiverNotesSection";

// The add and delete forms reach server actions, and with them the whole Next server runtime.
vi.mock("../note-actions", () => ({ addDiverNoteAction: vi.fn(), deleteDiverNoteAction: vi.fn() }));

afterEach(cleanup);

type Note = ComponentProps<typeof DiverNotesSection>["notes"][number];

function tripNote(): Note {
  return {
    note: {
      id: "note-1",
      shopId: "shop-1",
      personId: "person-1",
      bookingId: "booking-1",
      body: "Prefers the bow on the way out.",
      createdByPersonId: "person-9",
      createdAt: new Date("2026-07-20T14:00:00.000Z"),
      seq: 1,
      deletedAt: null,
      deletedByPersonId: null,
    },
    authorName: "Marisol Vega",
    tripId: "trip-1",
    tripTitle: "Two-Tank Reef — Molasses & French",
    tripStartsAt: new Date("2026-07-21T18:30:00.000Z"),
  };
}

describe("a note that came with a booking", () => {
  /** **The departure it came from is a 44px target**. */
  it("links to its departure through a full tap target", () => {
    render(
      <DiverNotesSection
        notes={[tripNote()]}
        shopSlug="blue-mantis"
        personId="person-1"
        locale="en-US"
        timezone="America/New_York"
        t={staffTranslator("en-US")}
      />,
    );

    const link = screen.getByRole("link", { name: /Two-Tank Reef/ });
    expect(link).toHaveAttribute("href", "/shop/blue-mantis/trips/trip-1");
    expect(link).toHaveClass(...tapTargetLinkClass.split(" "));
    expect(link).not.toHaveClass("inline-block");
    expect(link).not.toHaveClass("mt-1");
  });
});
