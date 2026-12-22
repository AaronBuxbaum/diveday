import { describe, expect, it } from "vitest";
import "@/test/fake-analytics";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { listStaff } from "@/db/trips/trips";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { getDiverProfile } from "@/features/people/divers/diver-profile";
import { nowDate } from "@/lib/time/clock";
import { PAPER_WAIVER_IDLE } from "@/lib/waivers/paper-waiver-form";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { redirectedTo } from "@/test/staff-session";
import {
  medicalReferralAnswers,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { markWaiverInPersonAction } from "./waiver-actions";

const waiverContext = waiverContextFor(fileScopedShopContext());
const HOUR_MS = 60 * 60 * 1000;

async function refusedDiver(outcome: "not_cleared" | null) {
  const { db, shop, booking, person } = await waiverContext();
  const signedAt = new Date(nowDate().getTime() - 3 * HOUR_MS);
  const issued = await issueWaiverRequest(db, {
    shopId: shop.id,
    bookingId: booking.id,
    now: signedAt,
  });
  if (!issued.ok) throw new Error("expected a waiver link");
  await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now: signedAt,
  });
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  const divemaster = staff.find((row) => row.roles.includes("divemaster"))?.person;
  if (!owner || !divemaster) throw new Error("demo staff missing");
  if (outcome) {
    const answered = await recordMedicalEvaluation(db, {
      outcome,
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: person.id,
      recordedByPersonId: owner.id,
      evaluatedOn: signedAt.toISOString().slice(0, 10),
      physicianName: "Dr. Imani Reyes",
      now: new Date(signedAt.getTime() + HOUR_MS),
    });
    if (!answered.ok) throw new Error("refusal not recorded");
  }
  await signInAsPerson(divemaster.id);
  const blockers = async () =>
    (await getBookingReadiness(db, shop.id, booking.id))?.blockers.map((blocker) => blocker.code);
  const standing = async () => (await getDiverProfile(db, shop.id, person.id))?.waiver;
  return { person, blockers, standing };
}

function paper({ attested }: { attested: boolean }) {
  const form = new FormData();
  if (attested) form.set("medicalAttested", "on");
  return form;
}

describe("paper recorded from the record of a diver a physician refused", () => {
  it("clears the diver's seat and keeps the refusal named, for any staffer", async () => {
    const { person, blockers, standing } = await refusedDiver("not_cleared");
    expect(await blockers()).toContain("medical_not_cleared");

    await redirectedTo(() =>
      markWaiverInPersonAction(person.id, PAPER_WAIVER_IDLE, paper({ attested: true })),
    );

    expect(await blockers()).not.toContain("medical_not_cleared");
    expect(await standing()).toMatchObject({
      state: "signed",
      medical: { overriddenRefusal: expect.objectContaining({ recordId: expect.any(String) }) },
    });
  });

  it("keeps the seat blocked when the medical attestation is missing", async () => {
    const { person, blockers } = await refusedDiver("not_cleared");

    expect(
      await markWaiverInPersonAction(person.id, PAPER_WAIVER_IDLE, paper({ attested: false })),
    ).toMatchObject({ status: "refused", refusal: "medical_attestation" });

    expect(await blockers()).toContain("medical_not_cleared");
  });

  it("does not lift a hold still waiting on the physician", async () => {
    const { person, blockers } = await refusedDiver(null);

    expect(
      await markWaiverInPersonAction(person.id, PAPER_WAIVER_IDLE, paper({ attested: true })),
    ).toMatchObject({ status: "refused", refusal: "awaits_physician" });

    expect(await blockers()).toContain("medical_review");
  });
});
