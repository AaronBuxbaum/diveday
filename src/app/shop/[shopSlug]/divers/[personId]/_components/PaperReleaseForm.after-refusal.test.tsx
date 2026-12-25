// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resolveDiverNotice } from "@/i18n/diver-notice-text";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import { aDiverProfile } from "@/test/diver-profile";
import { aWaiverRecord } from "@/test/waiver-record";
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

it("does not stand the paper form open the moment a physician's no is recorded", () => {
  const refused = aWaiverRecord({
    id: "w-refused",
    status: "medical_review",
    signedAt: new Date("2026-07-14T15:00:00.000Z"),
    medicalClearanceDeclinedAt: new Date("2026-07-21T15:00:00.000Z"),
    medicalClearanceDeclinedByPersonId: "staff-1",
    medicalClearanceEvaluatedOn: "2026-07-20",
  });
  render(
    <WaiverGroup
      diver={aDiverProfile({
        waiver: shopWaiverStanding({
          personSignedWaivers: [refused],
          currentTemplateVersion: 1,
          now: new Date("2026-07-21T15:00:05.000Z"),
        }),
      })}
      shopSlug="blue-mantis"
      personId="person-1"
      locale="en-US"
      t={staffTranslator("en-US")}
      timezone="America/Cancun"
      canOpenClearance={false}
      gap={undefined}
      status={resolveDiverNotice({
        notice: "medical-not-cleared-recorded",
        personId: "person-1",
        locale: "en-US",
      })}
    />,
  );
  expect(screen.getByText(/The physician did not clear this diver/)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
  ).toBeVisible();
});
