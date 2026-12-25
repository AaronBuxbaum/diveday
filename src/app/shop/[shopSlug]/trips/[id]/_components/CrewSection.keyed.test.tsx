// @vitest-environment jsdom

import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { aStaffMember } from "@/test/staff-member";
import { CrewSection } from "./CrewSection";
import type { CrewNotes } from "./trip-crew-notes";
import type { StaffList } from "./types";

afterEach(cleanup);

const NO_NOTES: CrewNotes = {
  overRatioWarning: null,
  underTargetNote: null,
  languageGapNote: null,
  ratingLapsedNote: null,
};
const t = staffTranslator("en-US");
const unassign = (name: string) => t("trips.crew.unassignAria", { name });

const staff: StaffList = [
  aStaffMember({ id: "dana", fullName: "Dana Reyes" }, ["instructor"]),
  aStaffMember({ id: "marcus", fullName: "Marcus Webb" }, ["divemaster"]),
];
const crewOfDana = ["dana"];
const noRoles = {};

function crew(
  tripId: string,
  updateCrewAction: (crew: unknown) => Promise<{ ok: boolean }>,
  crewIds = crewOfDana,
) {
  return (
    <CrewSection
      tripId={tripId}
      staff={staff}
      crewIds={crewIds}
      crewRoles={noRoles}
      onShiftIds={null}
      crewGapCode="none"
      shopSlug="blue-mantis"
      updateCrewAction={updateCrewAction}
      crewSchedule
      notes={NO_NOTES}
    />
  );
}

it("shows trip B's crew, never a person assigned on trip A", async () => {
  const write = vi.fn(async () => ({ ok: true }));
  const { rerender } = renderStaff(crew("trip-a", write));
  await userEvent.selectOptions(screen.getByLabelText(t("trips.crew.assignLabel")), "marcus");
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

  rerender(crew("trip-b", write));

  expect(screen.getByRole("button", { name: unassign("Dana Reyes") })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: unassign("Marcus Webb") })).toBeNull();
});

it("drops trip A's refusal when trip B opens", async () => {
  const refuse = vi.fn(async () => ({ ok: false }));
  const { rerender } = renderStaff(crew("trip-a", refuse));
  await userEvent.selectOptions(screen.getByLabelText(t("trips.crew.assignLabel")), "marcus");
  await screen.findByRole("alert");

  rerender(crew("trip-b", refuse));

  expect(screen.queryByRole("alert")).toBeNull();
});

it("draws the crew the server confirms after a write stands", async () => {
  const write = vi.fn(async () => ({ ok: true }));
  const { rerender } = renderStaff(crew("trip-a", write));
  await userEvent.selectOptions(screen.getByLabelText(t("trips.crew.assignLabel")), "marcus");
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

  rerender(crew("trip-a", write, ["dana", "marcus"]));

  expect(screen.getByRole("button", { name: unassign("Marcus Webb") })).toBeInTheDocument();
});
