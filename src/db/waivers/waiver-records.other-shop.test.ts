import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/db/client";
import { waiverRecords } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { now, waiverContextFor } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import {
  answerMedicalReferral,
  eraseWaiverGuardianEmail,
  eraseWaiverRecordsOf,
  issueWaiverRecord,
  markWaiverStarted,
  recordDiverMedicalForm,
  recordWaiverDeliveryAttempt,
  recordWaiverSealVerdict,
  refileWaiverRecord,
  releaseDiverMedicalFormFrom,
  sealWaiverRecord,
  signPendingWaiver,
  type WaiverRecordKey,
  withdrawDiverMedicalForm,
} from "./waiver-records";

const waiverContext = waiverContextFor(fileScopedShopContext());
const OTHER_SHOP = "00000000-0000-4000-8000-000000000000";

async function rowOf(db: DbExecutor, id: string) {
  const [row] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, id));
  if (!row) throw new Error(`record ${id} missing`);
  return row;
}

async function anotherShopsKey() {
  const { db, shop, booking, template } = await waiverContext();
  const issued = await issueWaiverRecord(db, {
    shopId: shop.id,
    bookingId: booking.id,
    personId: booking.personId,
    templateId: template.id,
    templateTitle: template.title,
    templateVersion: template.version,
    templateGeneration: template.materialGeneration,
    templateBody: template.body,
  });
  if (!issued) throw new Error("no record issued");
  await db
    .update(waiverRecords)
    .set({
      status: "medical_review",
      medicalReviewRequired: true,
      signedName: "Model Diver",
      signatureMethod: "typed_consent",
      consentedAt: now,
      signedAt: now,
      completedAt: now,
      diverMedicalFormUrl: "forms/held.pdf",
      diverMedicalFormSentAt: now,
    })
    .where(eq(waiverRecords.id, issued.id));
  const before = await rowOf(db, issued.id);
  const elsewhere: WaiverRecordKey = { shopId: OTHER_SHOP, waiverRecordId: issued.id };
  return { db, before, elsewhere, staff: booking.personId };
}

describe("a waiver record id from another shop writes nothing", () => {
  it("leaves the record exactly as it was through every writer addressed by record", async () => {
    const { db, before, elsewhere, staff } = await anotherShopsKey();
    const sealed = { ...before, integrityHash: "forged", integrityVersion: 3 };

    expect(await markWaiverStarted(db, elsewhere, now)).toBeUndefined();
    expect(
      await signPendingWaiver(db, elsewhere, {
        status: "completed",
        signedName: "Forged Signer",
        signatureMethod: "typed_consent",
        consentedAt: now,
        signedAt: now,
        completedAt: now,
      }),
    ).toBeUndefined();
    await sealWaiverRecord(db, elsewhere, sealed, now);
    await recordWaiverSealVerdict(db, elsewhere, {
      integrityValid: false,
      integrityCheckedAt: now,
    });
    expect(
      await answerMedicalReferral(db, elsewhere, {
        medicalClearedAt: now,
        medicalClearedByPersonId: staff,
      }),
    ).toBeUndefined();
    expect(
      await recordDiverMedicalForm(
        db,
        elsewhere,
        { url: "forms/forged.pdf", sentAt: now },
        { email: null, phone: null },
      ),
    ).toBeUndefined();
    expect(await releaseDiverMedicalFormFrom(db, elsewhere, "forms/held.pdf")).toBeUndefined();
    await withdrawDiverMedicalForm(db, elsewhere);
    expect(
      await recordWaiverDeliveryAttempt(db, elsewhere, {
        deliveryStatus: "sent",
        deliveryProviderMessageId: "forged",
      }),
    ).toBeUndefined();
    await refileWaiverRecord(db, elsewhere, {
      moved: {
        ...sealed,
        movedFromPersonId: before.personId,
        movedAt: now,
        movedByPersonId: staff,
      },
      now,
    });
    await eraseWaiverGuardianEmail(db, elsewhere, { actorPersonId: staff, now, written: sealed });
    expect(
      await eraseWaiverRecordsOf(
        db,
        { shopId: OTHER_SHOP, personId: before.personId },
        { now, actorPersonId: staff },
      ),
    ).toEqual([]);

    expect(await rowOf(db, before.id)).toEqual(before);
  });
});
