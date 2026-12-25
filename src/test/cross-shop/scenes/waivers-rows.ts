import { randomUUID } from "node:crypto";
import type { AppDb } from "@/db/client";
import { tripRequirements } from "@/db/schema";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers-templates";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { insertBooking, insertPerson, insertWaiverRecord } from "@/test/rows";
import type { ShopA } from "../fixture";
import { fromNow, insertScheduledTrip } from "./trips-rows";

const clearAnswers = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);
export const referralAnswers = {
  ...clearAnswers,
  responses: { ...clearAnswers.responses, q3: true },
};

export async function insertWaiverTrip(db: AppDb, a: ShopA) {
  const trip = await insertScheduledTrip(db, a, fromNow(72));
  await db
    .insert(tripRequirements)
    .values({ shopId: a.shopId, tripId: trip.id, requiresWaiver: true });
  return trip;
}

export async function insertSigner(db: AppDb, a: ShopA, tripId: string) {
  const email = `${randomUUID()}@example.com`;
  const phone = "+13055550177";
  const person = await insertPerson(db, a.shopId, { fullName: "Swept Signer", email, phone });
  const booking = await insertBooking(db, { shopId: a.shopId, tripId, personId: person.id });
  return { person, booking, email, phone };
}

type RecordOver = Partial<Parameters<typeof insertWaiverRecord>[1]>;

export async function insertPendingRecord(
  db: AppDb,
  a: ShopA,
  personId: string,
  over: RecordOver = {},
) {
  const template = await getCurrentWaiverTemplate(db, a.shopId);
  if (!template) throw new Error("no waiver template");
  return insertWaiverRecord(db, {
    shopId: a.shopId,
    personId,
    templateId: template.id,
    templateTitle: template.title,
    templateVersion: template.version,
    templateGeneration: template.materialGeneration,
    templateBody: template.body,
    ...over,
  });
}

export const signedFields = (at: Date) => ({
  status: "completed" as const,
  consentedAt: at,
  signedAt: at,
  completedAt: at,
  signedName: "Swept Signer",
  signatureMethod: "typed",
});

export const referralFields = (at: Date) => ({
  ...signedFields(at),
  status: "medical_review" as const,
  medicalReviewRequired: true,
  medicalAnswers: referralAnswers,
});
