// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { aStaffMember } from "@/test/staff-member";
import { CrewSection, type CrewSectionCopy } from "./CrewSection";
import type { StaffList } from "./types";

afterEach(cleanup);

const COPY: CrewSectionCopy = {
  heading: "Crew",
  courseNeedsInstructor: "This course needs an instructor.",
  overRatioWarning: null,
  underTargetNote: null,
  languageGapNote: null,
  ratingLapsedNote: null,
  noStaff: "No staff on file yet.",
  notAssignedYet: "Nobody assigned yet.",
  assignLabel: "Assign crew",
  assignOption: "Choose someone…",
  unassignAria: "Remove {name} from crew",
  assignFailed: "Couldn’t save that change.",
  assignClash: "{name} is already rostered on another departure at these hours.",
  clash: "Also rostered on {departure} at these hours.",
  onShift: "On shift",
  notOnShift: "Not on shift",
  manageShifts: "Manage shifts",
  roleAria: "Job {name} is doing on this trip",
  roleUnspecified: "Job not set",
  roleOptions: {
    instructor: "Instructor",
    divemaster: "Divemaster",
    captain: "Captain",
    crew: "Deck crew",
  },
};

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
      copy={COPY}
    />
  );
}

it("shows trip B's crew, never a person assigned on trip A", async () => {
  const write = vi.fn(async () => ({ ok: true }));
  const { rerender } = render(crew("trip-a", write));
  await userEvent.selectOptions(screen.getByLabelText("Assign crew"), "marcus");
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

  rerender(crew("trip-b", write));

  expect(screen.getByRole("button", { name: "Remove Dana Reyes from crew" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Remove Marcus Webb from crew" })).toBeNull();
});

it("drops trip A's refusal when trip B opens", async () => {
  const refuse = vi.fn(async () => ({ ok: false }));
  const { rerender } = render(crew("trip-a", refuse));
  await userEvent.selectOptions(screen.getByLabelText("Assign crew"), "marcus");
  await screen.findByRole("alert");

  rerender(crew("trip-b", refuse));

  expect(screen.queryByRole("alert")).toBeNull();
});

it("draws the crew the server confirms after a write stands", async () => {
  const write = vi.fn(async () => ({ ok: true }));
  const { rerender } = render(crew("trip-a", write));
  await userEvent.selectOptions(screen.getByLabelText("Assign crew"), "marcus");
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

  rerender(crew("trip-a", write, ["dana", "marcus"]));

  expect(screen.getByRole("button", { name: "Remove Marcus Webb from crew" })).toBeInTheDocument();
});
