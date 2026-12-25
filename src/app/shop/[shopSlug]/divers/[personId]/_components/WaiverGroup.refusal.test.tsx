// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WaiverRecord } from "@/db/schema";
import { buildDiverStatus, type DiverStatusRow } from "@/features/people/diver-status";
import { staffTranslator } from "@/i18n/staff-messages";
import { calculateReadiness } from "@/lib/boarding/readiness";
import { shopWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import { aDiverProfile } from "@/test/diver-profile";
import { aProfileBooking } from "@/test/profile-booking";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import type { DiverProfile } from "./shared";
import { WaiverGroup } from "./WaiverGroup";

const staff = staffTranslator("en-US");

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
    medicalClearanceEvaluatedOn: "2026-07-20",
    medicalClearanceDocumentUrl: "medical-clearances/w-refused.pdf",
    createdAt: new Date("2026-07-14T14:00:00.000Z"),
  });

  function onTomorrowsBoat(
    records: WaiverRecord[],
    seat: WaiverRecord | null,
    {
      waiverRequest = "not_sent",
      waiverSealFailed = false,
    }: Pick<Partial<DiverProfile>, "waiverRequest" | "waiverSealFailed"> = {},
  ) {
    const profile = aDiverProfile({
      person: { id: "person-1", fullName: "Priya Sharma", email: "priya@dive.day", phone: null },
      waiver: shopWaiverStanding({
        personSignedWaivers: records,
        currentTemplateVersion: 1,
        now: NOW,
      }),
      waiverRequest,
      waiverSealFailed,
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
      waiverSealFailed,
      certifications: [],
      participantType: "diver",
      now: NOW,
    });
    const gap = buildDiverStatus(profile, readiness, { now: NOW }).find(
      (row) => row.kind === "waiver",
    );
    return { profile, gap };
  }

  it("names the refusal on the door, dated by the physician's evaluation day", () => {
    const { profile, gap } = onTomorrowsBoat([refused], refused);
    renderCard(profile, false, gap);

    const group = screen.getByTestId("diver-file-group-waiver");
    expect(group.querySelector("summary")).toHaveTextContent(
      /^Waiver\s*Not cleared · Answered Jul 20, 2026/,
    );
    expect(group).not.toHaveTextContent(/Jul 14, 2026/);
    expect(group).not.toHaveTextContent(/Jul 21, 2026/);
    expect(group).not.toHaveTextContent(/Signed/);
  });

  it("keeps the refusal on the door when the release also failed its seal, with no route to a fresh link", () => {
    const sealed = { ...refused, integrityValid: false };
    const { profile, gap } = onTomorrowsBoat([sealed], sealed, { waiverSealFailed: true });
    renderCard(profile, true, gap);

    expect(gap?.action).toBeUndefined();
    expect(
      screen.getByTestId("diver-file-group-waiver").querySelector("summary"),
    ).toHaveTextContent(/^Waiver\s*Not cleared · Answered Jul 20, 2026 · Changed after signing/);
    expect(document.getElementById("waiver-send")).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
  });

  it("keeps the refusal on the door when the new waiver sent after retiring it failed to deliver", () => {
    const retired = { ...refused, supersededAt: new Date("2026-08-25T15:00:00.000Z") };
    const fresh = aWaiverRecord({
      id: "w-new",
      status: "pending",
      createdAt: new Date("2026-08-25T15:00:00.000Z"),
    });
    const { profile, gap } = onTomorrowsBoat([retired, fresh], refused, {
      waiverRequest: "failed",
    });
    renderCard(profile, false, gap);

    expect(
      screen.getByTestId("diver-file-group-waiver").querySelector("summary"),
    ).toHaveTextContent(/^Waiver\s*Not cleared · Answered Jul 20, 2026 · Failed to deliver/);
    expect(screen.getByTestId("diver-file-group-waiver")).not.toHaveTextContent(/Not signed/);
  });

  it("opens the physician's letter for a reader who may open it", () => {
    const { profile, gap } = onTomorrowsBoat([refused], refused);
    renderCard(profile, true, gap);
    expect(
      screen.getByRole("link", { name: staff("divers.waiver.openClearanceDocument") }),
    ).toHaveAttribute("href", "/api/medical-clearances/w-refused");
    cleanup();
    renderCard(profile, false, gap);
    expect(
      screen.queryByRole("link", { name: staff("divers.waiver.openClearanceDocument") }),
    ).toBeNull();
  });

  it("offers paper, and no link that would answer the questionnaire again", () => {
    const { profile, gap } = onTomorrowsBoat([refused], refused);
    renderCard(profile, true, gap);
    expect(document.getElementById("waiver-send")).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("divers.stats.sendWaiverViaSms") }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    );
    expect(
      within(screen.getByTestId("diver-file-group-waiver")).getByRole("button", {
        name: staff("shared.paperWaiver.recordPaperSignature"),
      }),
    ).toBeVisible();
  });

  it("offers no paper while the physician's answer is still awaited", () => {
    const waiting = aWaiverRecord({
      id: "w-waiting",
      status: "medical_review",
      signedAt: new Date("2026-07-14T15:00:00.000Z"),
      createdAt: new Date("2026-07-14T14:00:00.000Z"),
    });
    const { profile, gap } = onTomorrowsBoat([waiting], waiting);
    renderCard(profile, true, gap);
    expect(
      screen.queryByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeNull();
  });

  it("offers the routes to a cleared diver whose release ran out before the same boat", () => {
    const cleared = aWaiverRecord({
      id: "w-cleared",
      status: "medical_review",
      signedAt: new Date("2025-06-02T15:00:00.000Z"),
      medicalClearedAt: new Date("2025-06-09T15:00:00.000Z"),
      medicalClearedByPersonId: "staff-1",
      medicalClearanceEvaluatedOn: "2025-06-08",
      medicalClearancePhysicianName: "Dr. Ana Ruiz",
      createdAt: new Date("2025-06-02T14:00:00.000Z"),
    });
    const { profile, gap } = onTomorrowsBoat([cleared], null);
    renderCard(profile, true, gap);
    expect(document.getElementById("waiver-send")).toContainElement(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    );
    expect(
      screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeTruthy();
  });

  it("boards a clean release signed after the refusal was retired, linking the refusal", () => {
    const retired = { ...refused, supersededAt: new Date("2026-07-22T15:00:00.000Z") };
    const fresh = aWaiverRecord({
      id: "w-fresh",
      signedAt: new Date("2026-07-23T15:00:00.000Z"),
      medicalAnswers: { questionnaireId: "rstc", questionnaireVersion: 1, responses: {} },
      createdAt: new Date("2026-07-22T15:00:00.000Z"),
    });
    const { profile, gap } = onTomorrowsBoat([retired, fresh], fresh);
    renderCard(profile, true, gap);

    const group = screen.getByTestId("diver-file-group-waiver");
    expect(group.querySelector("summary")).toHaveTextContent(
      /Signed · Good until Jul 23, 2027.* · A physician did not clear them on Jul 20, 2026/,
    );
    expect(
      within(group).getByRole("link", { name: "View the physician’s decision" }),
    ).toHaveAttribute("href", expect.stringMatching(/\/divers\/person-1\/waivers\/w-refused$/));
    expect(document.getElementById("waiver-send")).toBeNull();
  });
});
