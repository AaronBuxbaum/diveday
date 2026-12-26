import type { AppDb } from "@/db/client";
import { threadWaiverAwaitsPhysician } from "@/db/waivers/waiver-doors";
import {
  earlierReferralForOpenHold,
  getDiverMedicalForm,
  getDiverMedicalFormForHold,
  getMedicalClearanceDocument,
  recordMedicalEvaluation,
  rejectDiverMedicalForm,
  retireMedicalRefusal,
} from "@/db/waivers/waivers-medical";
import {
  hasUnansweredMedicalHold,
  heldReferrals,
  recordsOnPassedSeats,
} from "@/db/waivers/waivers-medical-holds";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import {
  insertPendingRecord,
  insertSigner,
  insertWaiverTrip,
  referralFields,
} from "./waivers-rows";

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(nowDate().getTime() - days * DAY_MS);

async function insertReferred(
  db: AppDb,
  a: ShopA,
  over: Parameters<typeof insertPendingRecord>[3],
) {
  const trip = await insertWaiverTrip(db, a);
  const signer = await insertSigner(db, a, trip.id);
  const record = await insertPendingRecord(db, a, signer.person.id, {
    bookingId: signer.booking.id,
    ...referralFields(nowDate()),
    ...over,
  });
  return { ...signer, record };
}

const holdScene = scene(
  async (db, a) => {
    const held = await insertReferred(db, a, {});
    const earlier = await insertPendingRecord(db, a, held.person.id, {
      ...referralFields(daysAgo(30)),
      supersededAt: daysAgo(20),
    });
    const trip = await insertWaiverTrip(db, a);
    const other = await insertSigner(db, a, trip.id);
    const passed = await insertPendingRecord(db, a, held.person.id, {
      bookingId: other.booking.id,
      ...referralFields(daysAgo(40)),
      supersededAt: daysAgo(35),
    });
    return { held, earlier, passed };
  },
  ({ shopId, staffId, shop }, { held }) => [
    call(hasUnansweredMedicalHold, shopId, held.person.id),
    call(recordsOnPassedSeats, shopId, held.person.id),
    call(heldReferrals, shopId, held.person.id),
    call(earlierReferralForOpenHold, shopId, held.person.id, shop.timezone),
    call(threadWaiverAwaitsPhysician, { shopId, bookingId: held.booking.id }),
    call(recordMedicalEvaluation, {
      shopId,
      timeZone: shop.timezone,
      personId: held.person.id,
      recordedByPersonId: staffId,
      outcome: "cleared",
      evaluatedOn: calendarDateInTimezone(nowDate(), shop.timezone),
      physicianName: "Dr Swept",
    }),
  ],
);

const answeredScene = scene(
  async (db, a) => {
    const today = calendarDateInTimezone(nowDate(), a.shop.timezone);
    const declined = await insertReferred(db, a, {
      medicalClearanceDeclinedAt: nowDate(),
      medicalClearanceDeclinedByPersonId: a.staffId,
      medicalClearanceEvaluatedOn: today,
      medicalClearancePhysicianName: "Dr Swept",
      medicalClearanceDocumentUrl: "https://swept.example.com/clearance.pdf",
    });
    const waiting = await insertReferred(db, a, {
      diverMedicalFormUrl: "https://swept.example.com/form.pdf",
      diverMedicalFormSentAt: nowDate(),
    });
    return { declined, waiting };
  },
  ({ shopId, staffId }, { declined, waiting }) => [
    call(retireMedicalRefusal, {
      shopId,
      bookingId: declined.booking.id,
      actorPersonId: staffId,
    }),
    call(getMedicalClearanceDocument, shopId, declined.record.id),
    call(getDiverMedicalForm, shopId, waiting.record.id),
    call(getDiverMedicalFormForHold, shopId, waiting.person.id),
    call(rejectDiverMedicalForm, {
      shopId,
      personId: waiting.person.id,
      recordId: waiting.record.id,
      sentAt: nowDate(),
      actorPersonId: staffId,
    }),
  ],
);

export const MEDICAL_SCENES: readonly Scene[] = [holdScene, answeredScene];
