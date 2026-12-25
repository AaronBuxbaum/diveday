// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { blocked, fixtures, noop, renderRoster } from "./roster.test-support";
import type { RosterPrivateNote } from "./roster-model";
import { SeatNotes } from "./SeatNotes";

afterEach(cleanup);

const t = staffTranslator("en-US");

function note(id: string, body: string, deletable?: boolean): RosterPrivateNote {
  return {
    note: {
      id,
      shopId: "shop-1",
      personId: "person-1",
      bookingId: "a",
      body,
      createdByPersonId: "staff-1",
      createdAt: new Date("2026-08-20T15:00:00Z"),
      seq: 1,
      deletedAt: null,
      deletedByPersonId: null,
    },
    authorName: "Dana Lead",
    ...(deletable === undefined ? {} : { deletable }),
  };
}

function renderNotes(notes: RosterPrivateNote[]) {
  return render(
    <SeatNotes
      bookingId="a"
      notes={notes}
      t={t}
      locale="en-US"
      shopTimezone="America/New_York"
      addNoteAction={noop}
      deleteNoteAction={noop}
    />,
  );
}

describe("the roster's row geometry", () => {
  it("draws the notes as the last row of the opened guest's facts, changed like every other", () => {
    const { container } = renderRoster(fixtures);

    const row = instance(container.querySelector(`#booking-${blocked.booking.id}`), HTMLElement);
    const facts = instance(row.querySelector("[data-guest-facts]"), HTMLElement);
    const notes = instance(
      within(facts).getByText(t("trips.fact.notes")).closest("details"),
      HTMLElement,
    );
    expect(facts.lastElementChild).toBe(notes);
    expect(within(notes).getByText("None")).toBeVisible();
    // Nothing on file, so the row's one word is "Add"; it opens the form under it.
    expect(notes.querySelector("summary")).toHaveTextContent(/Add$/);
  });
});

describe("SeatNotes", () => {
  it("offers the first note when there is none", () => {
    renderNotes([]);
    expect(screen.getByText(t("trips.roster.addFirstNoteSummary"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("trips.roster.delete") })).toBeNull();
  });

  it("counts the notes, and offers Delete only on a note the reader may delete", () => {
    renderNotes([note("n1", "Prefers the bow"), note("n2", "Left early last time", false)]);
    expect(screen.getByText(t("trips.roster.privateStaffNotes", { count: 2 }))).toBeTruthy();
    expect(screen.getByText("Prefers the bow")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: t("trips.roster.delete") })).toHaveLength(1);
  });
});
