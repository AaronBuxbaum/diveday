import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordDiverActivity } from "@/db/platform/operations";
import { waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import {
  medicalReferralAnswers,
  now,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { getWaiverForToken } from "./waiver-doors";
import { completeWaiver } from "./waivers-completion";
import {
  attachDiverMedicalForm,
  contactOnFile,
  recordMedicalEvaluation,
  rejectDiverMedicalForm,
} from "./waivers-medical";
import { issueWaiverRequest } from "./waivers-requests";

const waiverContext = waiverContextFor(fileScopedShopContext());
const FORM_URL = "https://media.example.com/medical-clearances/diver-form.jpg";
const LETTER_URL = "https://media.example.com/medical-clearances/staff-letter.pdf";
const EVALUATED_ON = "2026-07-18";
const later = new Date(now.getTime() + 60_000);
const ROW_LOCK = /^select "diver_medical_form_url".* from "waiver_records".* for update/;

async function openedForm() {
  const { db, shop, booking, person } = await waiverContext();
  const [entry] = await listStaff(db, shop.id);
  if (!entry) throw new Error("demo staff missing");
  const staff = entry.person;
  const issued = await issueWaiverRequest(db, {
    shopId: shop.id,
    bookingId: booking.id,
    actorPersonId: staff.id,
    now,
  });
  if (!issued.ok) throw new Error("expected a waiver link");
  await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now,
  });
  const state = await getWaiverForToken(db, issued.key, now);
  if (state.state !== "completed") throw new Error("expected a completed record");
  const record = state.record;
  await attachDiverMedicalForm(db, record, FORM_URL, await contactOnFile(db, record), later);
  await recordDiverActivity(db, {
    shopId: shop.id,
    personId: person.id,
    actorPersonId: staff.id,
    code: "diver_medical_form_opened",
    waiverRecordId: record.id,
  });
  const answer = (
    executor: typeof db,
    over: Partial<Parameters<typeof recordMedicalEvaluation>[1]> = {},
  ) =>
    recordMedicalEvaluation(executor, {
      outcome: "cleared",
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: person.id,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      diverFormRecordId: record.id,
      physicianName: "Dr. Imani Reyes",
      now: later,
      ...over,
    });
  const turnAway = () =>
    rejectDiverMedicalForm(db, {
      shopId: shop.id,
      personId: person.id,
      recordId: record.id,
      sentAt: later,
      actorPersonId: staff.id,
    });
  return { db, staff, record, answer, turnAway };
}

describe("a second Record on the diver's form", () => {
  it.each([
    ["cleared", { ok: true, outcome: "cleared", alreadyRecorded: true }],
    ["not_cleared", { ok: false, reason: "answer_already_recorded" }],
  ] as const)(
    "reports the clearance a colleague landed first to a %s",
    async (outcome, expected) => {
      const { db, staff, record, answer } = await openedForm();
      // What the first Record commits while the second waits on the row lock.
      const racing = withRacingStatement(db, ROW_LOCK, (executor) =>
        executor
          .update(waiverRecords)
          .set({
            medicalClearedAt: later,
            medicalClearedByPersonId: staff.id,
            medicalClearanceEvaluatedOn: EVALUATED_ON,
            medicalClearancePhysicianName: "Dr. Imani Reyes",
            medicalClearanceDocumentUrl: FORM_URL,
            medicalClearanceDocumentFromDiver: true,
            diverMedicalFormUrl: null,
          })
          .where(eq(waiverRecords.id, record.id)),
      );
      expect(await answer(racing, { outcome })).toMatchObject(expected);
    },
  );

  it("reports the refusal a colleague landed first", async () => {
    const { db, staff, record, answer } = await openedForm();
    const racing = withRacingStatement(db, ROW_LOCK, (executor) =>
      executor
        .update(waiverRecords)
        .set({
          medicalClearanceDeclinedAt: later,
          medicalClearanceDeclinedByPersonId: staff.id,
          medicalClearanceEvaluatedOn: EVALUATED_ON,
          medicalClearancePhysicianName: "Dr. Imani Reyes",
          diverMedicalFormUrl: null,
        })
        .where(eq(waiverRecords.id, record.id)),
    );
    expect(await answer(racing)).toEqual({ ok: false, reason: "answer_already_recorded" });
  });

  it("answers a repeat sent after the first landed", async () => {
    const { db, answer } = await openedForm();
    expect(await answer(db)).toMatchObject({ ok: true, alreadyRecorded: false });
    expect(await answer(db)).toMatchObject({ ok: true, alreadyRecorded: true });
  });

  it.each([
    ["a letter, the stale tick still posted", { documentUrl: LETTER_URL, physicianName: null }],
    ["a typed name and no form chosen", { diverFormRecordId: null }],
  ])("still takes %s once the form was turned away", async (_what, evidence) => {
    const { db, answer, turnAway } = await openedForm();
    expect(await turnAway()).toEqual({ ok: true });
    expect(await answer(db)).toEqual({ ok: false, reason: "diver_form_gone" });
    expect(await answer(db, evidence)).toMatchObject({ ok: true, alreadyRecorded: false });
  });
});
