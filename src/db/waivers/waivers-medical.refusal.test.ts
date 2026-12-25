import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { anonymizeDiver } from "@/features/records/anonymize";
import { waiverStanding } from "@/lib/waivers/waiver-records-standing";
import { isCleanCompletion, isUnresolvedMedicalHold } from "@/lib/waivers/waivers";
import { fileScopedShopContext } from "@/test/db";
import {
  medicalReferralAnswers,
  now,
  recordMedicalEvaluationForShop as recordMedicalEvaluation,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { completeWaiver } from "./waivers-completion";
import { getMedicalClearanceDocument } from "./waivers-medical";
import { hasUnansweredMedicalHold } from "./waivers-medical-holds";
import { issueWaiverRequest } from "./waivers-requests";

const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);

describe("physician medical clearance", () => {
  const EVALUATED_ON = "2026-07-18";

  async function heldContext() {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
    if (!issued.ok) throw new Error("expected a waiver link");
    await completeWaiver(db, issued.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now,
    });
    const staff = await staffPerson(db, shop.id);
    return { ...context, staff };
  }

  async function staffPerson(db: Awaited<ReturnType<typeof waiverContext>>["db"], shopId: string) {
    const [staff] = await listStaff(db, shopId);
    if (!staff) throw new Error("demo staff missing");
    return staff.person;
  }

  it("records a refusal without lifting the block, and says the answer arrived", async () => {
    // The whole point: without this, a diver whose physician said
    // no is indistinguishable from one nobody has heard from, so the shop keeps
    // chasing and the crew never learned the answer.
    const { db, shop, booking, staff } = await heldContext();
    const declinedAt = new Date(now.getTime() + 60_000);
    const outcome = await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      physicianName: "Dr. Imani Reyes",
      now: declinedAt,
    });
    expect(outcome).toMatchObject({ ok: true, outcome: "not_cleared", alreadyRecorded: false });

    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(
        and(eq(waiverRecords.bookingId, booking.id), eq(waiverRecords.status, "medical_review")),
      );
    expect(record).toMatchObject({
      status: "medical_review",
      // The safety property, pinned: nothing a refusal writes may read as a
      // clearance to the consumers that key off `medicalClearedAt`.
      medicalClearedAt: null,
      medicalClearedByPersonId: null,
      medicalClearanceDeclinedAt: declinedAt,
      medicalClearanceDeclinedByPersonId: staff.id,
      medicalClearanceEvaluatedOn: EVALUATED_ON,
    });
    expect(isUnresolvedMedicalHold(record)).toBe(true);
    expect(isCleanCompletion(record)).toBe(false);
    expect(waiverStanding(record)).toBe("medical_not_cleared");

    // Fail-closed end to end: readiness still refuses to board them, and the
    // blocker it raises is the one that says why.
    const after = await getBookingReadiness(db, shop.id, booking.id);
    expect(after?.blockers).toContainEqual(
      expect.objectContaining({ code: "medical_not_cleared" }),
    );
    expect(after?.blockers).not.toContainEqual(expect.objectContaining({ code: "medical_review" }));
  });

  it("refuses a clearance on a record a physician already refused, in both directions", async () => {
    // A recorded "no" is not erasable from the desk. A diver re-evaluated after
    // a refusal is answering a fresh disclosure, which signs a new release.
    const { db, shop, booking, staff } = await heldContext();
    const base = {
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      physicianName: "Dr. Imani Reyes",
    };
    await recordMedicalEvaluation(db, { ...base, outcome: "not_cleared", now });
    expect(
      await recordMedicalEvaluation(db, {
        ...base,
        outcome: "cleared",
        now: new Date(now.getTime() + 60_000),
      }),
    ).toEqual({ ok: false, reason: "answer_already_recorded" });

    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(
        and(eq(waiverRecords.bookingId, booking.id), eq(waiverRecords.status, "medical_review")),
      );
    expect(record.medicalClearedAt).toBeNull();
    expect(record.medicalClearanceDeclinedAt).not.toBeNull();
  });

  it("refuses a refusal on a record a physician already cleared", async () => {
    // The same rule read the other way, so neither answer is the one that can
    // be quietly overwritten.
    const { db, shop, booking, staff } = await heldContext();
    const base = {
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      physicianName: "Dr. Imani Reyes",
    };
    await recordMedicalEvaluation(db, { ...base, outcome: "cleared", now });
    expect(
      await recordMedicalEvaluation(db, {
        ...base,
        outcome: "not_cleared",
        now: new Date(now.getTime() + 60_000),
      }),
    ).toEqual({ ok: false, reason: "answer_already_recorded" });
  });

  it("is idempotent on a repeated refusal, and never rewrites who recorded it", async () => {
    const { db, shop, booking, staff } = await heldContext();
    const base = {
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      physicianName: "Dr. Imani Reyes",
      outcome: "not_cleared",
    } as const;
    const first = new Date(now.getTime() + 60_000);
    await recordMedicalEvaluation(db, { ...base, now: first });
    expect(
      await recordMedicalEvaluation(db, { ...base, now: new Date(now.getTime() + 120_000) }),
    ).toMatchObject({ ok: true, outcome: "not_cleared", alreadyRecorded: true });
    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(
        and(eq(waiverRecords.bookingId, booking.id), eq(waiverRecords.status, "medical_review")),
      );
    expect(record.medicalClearanceDeclinedAt).toEqual(first);
  });

  it("applies a refusal the same evidence rules as a clearance", async () => {
    // Same act, same evidence: the refusal is the record of why somebody stayed
    // ashore, so it may not be the cheaper one to write.
    const { db, shop, booking, staff } = await heldContext();
    const base = {
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      outcome: "not_cleared",
      now,
    } as const;
    expect(await recordMedicalEvaluation(db, { ...base, evaluatedOn: EVALUATED_ON })).toEqual({
      ok: false,
      reason: "evidence_required",
    });
    expect(
      await recordMedicalEvaluation(db, { ...base, evaluatedOn: "", physicianName: "Dr. Reyes" }),
    ).toEqual({ ok: false, reason: "evaluation_date_required" });
    expect(
      await recordMedicalEvaluation(db, {
        ...base,
        evaluatedOn: "2026-01-01",
        physicianName: "Dr. Reyes",
      }),
    ).toEqual({ ok: false, reason: "evaluation_predates_disclosure" });
  });

  it("hands back the refused evaluation itself, which a claims reader asks for first", async () => {
    // The document read was narrowed to clearances when it shipped. A refusal's
    // own letter is the one an insurer wants, and storing it with no way back
    // to it is retention with no retrieval value.
    const { db, shop, booking, staff } = await heldContext();
    await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      documentUrl: "https://media.example.com/medical-clearances/refused.pdf",
      now,
    });
    const [held] = await db
      .select()
      .from(waiverRecords)
      .where(
        and(eq(waiverRecords.bookingId, booking.id), eq(waiverRecords.status, "medical_review")),
      );
    expect(await getMedicalClearanceDocument(db, shop.id, held.id)).toEqual({
      url: "https://media.example.com/medical-clearances/refused.pdf",
      personId: booking.personId,
    });
  });

  it("stops asking for an answer once a refusal has arrived", async () => {
    // `hasUnansweredMedicalHold` and `isUnresolvedMedicalHold` deliberately
    // disagree here, and this is the pair that proves it: no answer is
    // outstanding, and the diver is still blocked.
    const { db, shop, booking, staff } = await heldContext();
    expect(await hasUnansweredMedicalHold(db, shop.id, booking.personId)).toBe(true);
    await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      physicianName: "Dr. Imani Reyes",
      now,
    });
    expect(await hasUnansweredMedicalHold(db, shop.id, booking.personId)).toBe(false);
    const after = await getBookingReadiness(db, shop.id, booking.id);
    expect(after?.status).toBe("blocked");
  });

  it("erases a refused evaluation the way it erases a cleared one", async () => {
    // The erasure exemption on `..._evidenced` was written for a clearance
    // evidenced only by a document; a refusal reaches the same clause and would
    // otherwise take the whole erasure transaction down with it.
    const { db, shop, booking, staff } = await heldContext();
    await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      documentUrl: "https://media.example.com/medical-clearances/refused.pdf",
      now,
    });
    await anonymizeDiver(db, {
      shopId: shop.id,
      personId: booking.personId,
      actorPersonId: staff.id,
    });
    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(
        and(eq(waiverRecords.bookingId, booking.id), eq(waiverRecords.status, "medical_review")),
      );
    expect(record.medicalClearanceDocumentUrl).toBeNull();
    // The shop's own act survives the erasure, as a clearance's does.
    expect(record.medicalClearanceDeclinedAt).not.toBeNull();
    expect(record.medicalClearanceDeclinedByPersonId).toBe(staff.id);
  });

  it("answers the cheap pre-read the surface runs before it stores an evaluation", async () => {
    // The upload happens only when this says yes, so that a staffer who opens
    // the wrong diver's record never puts a real physician's evaluation into
    // the bucket with no row pointing at it (security review H2).
    const { db, shop, booking, staff } = await heldContext();
    expect(await hasUnansweredMedicalHold(db, shop.id, booking.personId)).toBe(true);
    await recordMedicalEvaluation(db, {
      outcome: "cleared",
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      physicianName: "Dr. Imani Reyes",
      now,
    });
    expect(await hasUnansweredMedicalHold(db, shop.id, booking.personId)).toBe(false);
  });

  async function releaseLeftOpen(outcome: "cleared" | "not_cleared") {
    const { db, shop, booking, staff } = await heldContext();
    const open = await issueWaiverRequest(db, { shopId: shop.id, personId: booking.personId, now });
    if (!open.ok) throw new Error("expected a release with no seat");
    await recordMedicalEvaluation(db, {
      outcome,
      shopId: shop.id,
      personId: booking.personId,
      recordedByPersonId: staff.id,
      evaluatedOn: EVALUATED_ON,
      physicianName: "Dr. Imani Reyes",
      now: new Date(now.getTime() + 60_000),
    });
    const [record] = await db
      .select({ supersededAt: waiverRecords.supersededAt })
      .from(waiverRecords)
      .where(and(eq(waiverRecords.shopId, shop.id), eq(waiverRecords.id, open.recordId)));
    return record?.supersededAt ?? null;
  }

  it("closes a release the diver still had open to sign when the physician says no", async () => {
    expect(await releaseLeftOpen("not_cleared")).toEqual(new Date(now.getTime() + 60_000));
  });

  it("leaves that release open when the physician clears the diver", async () => {
    expect(await releaseLeftOpen("cleared")).toBeNull();
  });
});
