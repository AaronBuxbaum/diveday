// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WaiverRecord } from "@/db/schema";
import { buildDiverStatus, type DiverStatusRow } from "@/features/people/diver-status";
import { staffTranslator } from "@/i18n/staff-messages";
import { calculateReadiness } from "@/lib/boarding/readiness";
import { shopWaiverStanding } from "@/lib/waivers/waivers";
import { aDiverProfile } from "@/test/diver-profile";
import { aProfileBooking } from "@/test/profile-booking";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import type { DiverProfile } from "./shared";
import { WaiverGroup } from "./WaiverGroup";

vi.mock("../waiver-actions", () => ({
  markWaiverInPersonAction: vi.fn(),
  recordMedicalClearanceAction: vi.fn(),
  rejectDiverMedicalFormAction: vi.fn(),
}));
vi.mock("@/app/actions/held-sends", () => ({
  holdSendAction: vi.fn(),
  undoHeldSendAction: vi.fn(),
  releaseHeldSendAction: vi.fn(),
}));

afterEach(cleanup);

function renderCard(
  profile: DiverProfile,
  canOpenClearance: boolean,
  gap: DiverStatusRow | undefined,
) {
  return render(
    <WaiverGroup
      diver={profile}
      shopSlug="blue-mantis"
      personId="person-1"
      locale="en-US"
      t={staffTranslator("en-US")}
      timezone="America/Cancun"
      canOpenClearance={canOpenClearance}
      gap={gap}
    />,
  );
}

describe("a diver a physician refused (H-20261007-after-physician-says-no)", () => {
  const NOW = new Date("2026-08-26T18:00:00.000Z");
  const refused = aWaiverRecord({
    id: "w-refused",
    status: "medical_review",
    signedAt: new Date("2026-07-14T15:00:00.000Z"),
    medicalClearanceDeclinedAt: new Date("2026-07-21T15:00:00.000Z"),
    medicalClearanceDeclinedByPersonId: "staff-1",
    medicalClearanceDocumentUrl: "medical-clearances/w-refused.pdf",
  });

  function onTomorrowsBoat(records: WaiverRecord[], seat: WaiverRecord | null) {
    const profile = aDiverProfile({
      person: { id: "person-1", fullName: "Priya Sharma", email: "priya@dive.day", phone: null },
      waiver: shopWaiverStanding({
        personSignedWaivers: records,
        currentTemplateVersion: 1,
        now: NOW,
      }),
      waiverRequest: "not_sent",
      bookings: [
        aProfileBooking({
          booking: { id: "b1", status: "booked", tripId: "trip-b1" },
          trip: {
            id: "trip-b1",
            title: "Two-Tank Reef",
            startsAt: new Date("2026-08-27T11:00:00.000Z"),
            status: "scheduled",
          },
        }),
      ],
    });
    const readiness = calculateReadiness({
      timezone: "UTC",
      requirement: aTripRequirement({ tripId: "trip-b1" }),
      waiver: seat,
      certifications: [],
      participantType: "diver",
      now: NOW,
    });
    const gap = buildDiverStatus(profile, readiness, { now: NOW }).find(
      (row) => row.kind === "waiver",
    );
    return { profile, gap };
  }

  it("names the refusal on the door, dated by the physician's answer", () => {
    const { profile, gap } = onTomorrowsBoat([refused], refused);
    renderCard(profile, false, gap);

    const group = screen.getByTestId("diver-file-group-waiver");
    expect(group.querySelector("summary")).toHaveTextContent(
      /^Waiver\s*Not cleared · Answered Jul 21, 2026/,
    );
    expect(group).not.toHaveTextContent(/Jul 14, 2026/);
    expect(group).not.toHaveTextContent(/Signed/);
  });

  it("opens the physician's letter for a reader who may open it", () => {
    const { profile, gap } = onTomorrowsBoat([refused], refused);
    renderCard(profile, true, gap);
    expect(screen.getByRole("link", { name: "Open the physician’s evaluation" })).toHaveAttribute(
      "href",
      "/api/medical-clearances/w-refused",
    );
    cleanup();
    renderCard(profile, false, gap);
    expect(screen.queryByRole("link", { name: "Open the physician’s evaluation" })).toBeNull();
  });

  it("offers no route to a fresh signature that would answer the questionnaire again", () => {
    const { profile, gap } = onTomorrowsBoat([refused], refused);
    renderCard(profile, true, gap);
    expect(document.getElementById("waiver-send")).toBeNull();
    expect(screen.queryByRole("button", { name: "Email waiver" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark signed on paper" })).toBeNull();
  });

  it("offers the routes to a cleared diver whose release ran out before the same boat", () => {
    const cleared = aWaiverRecord({
      id: "w-cleared",
      status: "medical_review",
      signedAt: new Date("2025-06-02T15:00:00.000Z"),
      medicalClearedAt: new Date("2025-06-09T15:00:00.000Z"),
      medicalClearedByPersonId: "staff-1",
    });
    const { profile, gap } = onTomorrowsBoat([cleared], null);
    renderCard(profile, true, gap);
    expect(document.getElementById("waiver-send")).toContainElement(
      screen.getByRole("button", { name: "Email waiver" }),
    );
    expect(screen.getByRole("button", { name: "Mark signed on paper" })).toBeTruthy();
  });

  it("boards a clean release signed after the refusal was retired, linking the refusal", () => {
    const retired = { ...refused, supersededAt: new Date("2026-07-22T15:00:00.000Z") };
    const fresh = aWaiverRecord({
      id: "w-fresh",
      signedAt: new Date("2026-07-23T15:00:00.000Z"),
      medicalAnswers: { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} },
    });
    const { profile, gap } = onTomorrowsBoat([retired, fresh], fresh);
    renderCard(profile, true, gap);

    const group = screen.getByTestId("diver-file-group-waiver");
    expect(group.querySelector("summary")).toHaveTextContent(
      /Signed · Good until Jul 23, 2027.* · A physician did not clear them on Jul 21, 2026/,
    );
    expect(
      within(group).getByRole("link", { name: "View the physician’s decision" }),
    ).toHaveAttribute("href", expect.stringMatching(/\/divers\/person-1\/waivers\/w-refused$/));
    expect(document.getElementById("waiver-send")).toBeNull();
  });
});
