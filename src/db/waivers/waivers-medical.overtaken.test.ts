import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordDiverActivity } from "@/db/platform/operations";
import { waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import { insertPerson } from "@/test/rows";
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
  revealDoctorReferral,
} from "./waivers-medical";
import { issueWaiverRequest } from "./waivers-requests";

const waiverContext = waiverContextFor(fileScopedShopContext());
const FORM_URL = "https://media.example.com/medical-clearances/diver-form.jpg";
const EVALUATED_ON = "2026-07-18";
const later = new Date(now.getTime() + 60_000);

async function heldDiver() {
  const { db, shop, booking, person } = await waiverContext();
  const [entry] = await listStaff(db, shop.id);
  if (!entry) throw new Error("demo staff missing");
  const staff = entry.person;
  const sign = async (release: { bookingId: string } | { personId: string }, at: Date) => {
    const issued = await issueWaiverRequest(db, { shopId: shop.id, ...release, now: at });
    if (!issued.ok) throw new Error(`release refused: ${issued.reason}`);
    await completeWaiver(db, issued.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now: at,
    });
    const state = await getWaiverForToken(db, issued.key, at);
    if (state.state !== "completed") throw new Error("expected a completed record");
    return state.record;
  };
  const record = await sign({ bookingId: booking.id }, now);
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
      physicianName: "Dr. Imani Reyes",
      now: later,
      ...over,
    });
  return { db, shop, person, staff, record, sign, answer };
}

it.each([
  ["cleared", { ok: true, outcome: "cleared", alreadyRecorded: true }],
  ["not_cleared", { ok: false, reason: "answer_already_recorded" }],
] as const)("reports the clearance a colleague landed first to a %s", async (outcome, expected) => {
  const { db, staff, record, answer } = await heldDiver();
  const racing = withRacingStatement(db, /^update "waiver_records"/, (executor) =>
    executor
      .update(waiverRecords)
      .set({
        medicalClearedAt: now,
        medicalClearedByPersonId: staff.id,
        medicalClearanceEvaluatedOn: EVALUATED_ON,
        medicalClearancePhysicianName: "Dr. First",
      })
      .where(eq(waiverRecords.id, record.id)),
  );
  expect(await answer(racing, { outcome })).toMatchObject(expected);
  const [row] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, record.id));
  expect(row).toMatchObject({
    medicalClearancePhysicianName: "Dr. First",
    medicalClearanceDeclinedAt: null,
  });
});

it("moves a form sent on an earlier hold to the release it answers", async () => {
  const { db, shop, person, staff, record, sign, answer } = await heldDiver();
  const sent = await attachDiverMedicalForm(
    db,
    record,
    FORM_URL,
    await contactOnFile(db, record),
    later,
  );
  expect(sent).toBe("sent");
  await recordDiverActivity(db, {
    shopId: shop.id,
    personId: person.id,
    actorPersonId: staff.id,
    code: "diver_medical_form_opened",
    waiverRecordId: record.id,
  });
  const again = await sign({ personId: person.id }, later);
  expect(await answer(db, { diverFormRecordId: record.id })).toMatchObject({
    ok: true,
    recordId: again.id,
    outcome: "cleared",
  });
  const rows = await db
    .select({
      id: waiverRecords.id,
      form: waiverRecords.diverMedicalFormUrl,
      evidence: waiverRecords.medicalClearanceDocumentUrl,
    })
    .from(waiverRecords)
    .where(eq(waiverRecords.personId, person.id));
  expect(rows).toContainEqual({ id: record.id, form: null, evidence: null });
  expect(rows).toContainEqual({ id: again.id, form: null, evidence: FORM_URL });
});

it("asks for evidence before it looks for a hold", async () => {
  const { db, shop, answer } = await heldDiver();
  const unheld = await insertPerson(db, shop.id);
  expect(await answer(db, { personId: unheld.id, physicianName: " " })).toEqual({
    ok: false,
    reason: "evidence_required",
  });
});

it("reveals nothing to a request that read the diver's contact before either half of it changed", async () => {
  const { db, record } = await heldDiver();
  const onFile = await contactOnFile(db, record);
  if (!onFile) throw new Error("the held diver has no contact row");
  const reveal = (read: typeof onFile) =>
    revealDoctorReferral(db, record, "1900-01-01", read, later);
  expect(await reveal(onFile)).not.toBeNull();
  expect(await reveal({ ...onFile, phone: "+13055550199" })).toBeNull();
  expect(await reveal({ ...onFile, email: "before@example.com" })).toBeNull();
});
