import { sql } from "drizzle-orm";
import {
  answerMedicalReferral,
  eraseWaiverGuardianEmail,
  forgetWaiverMessageIds,
  issueWaiverRecord,
  recordSignedWaiver,
  recordWaiverDeliveryAttempt,
  recordWaiverProviderStatus,
  recordWaiverSealVerdict,
  refileWaiverRecord,
  sealWaiverRecord,
  signPendingWaiver,
} from "@/db/waivers/waiver-records";
import { instance, text } from "@/test/narrow";
import type { DatabaseFunction, HandFill, Perspective } from "./plan";

const valuesOf = ({ values }: Perspective) => ({
  now: instance(values.now, Date),
  personId: text(values.personId),
  templateId: text(values.templateId),
});

const recordOf = (perspective: Perspective) => ({
  shopId: perspective.shop.id,
  waiverRecordId: text(perspective.values.waiverRecordId),
});

const templateCopy = (perspective: Perspective) => ({
  templateId: valuesOf(perspective).templateId,
  templateTitle: "Swept",
  templateVersion: 1,
  templateGeneration: 1,
  templateBody: "Swept",
});

const unsealed = { integrityHash: null, integrityVersion: null };

const signedAtDesk = (perspective: Perspective) => {
  const { now } = valuesOf(perspective);
  return {
    status: "completed",
    signedName: "Swept",
    signatureMethod: "in_person_attested",
    consentedAt: now,
    signedAt: now,
    completedAt: now,
  };
};

export const WAIVER_RECORDS_HAND_FILLED: ReadonlyArray<[DatabaseFunction, HandFill]> = [
  [
    issueWaiverRecord,
    (perspective) => {
      const { personId, now } = valuesOf(perspective);
      const seat = { shopId: perspective.shop.id, bookingId: null, personId, supersededAt: now };
      return [{ ...seat, ...templateCopy(perspective) }];
    },
  ],
  [
    recordSignedWaiver,
    (perspective) => {
      const { personId, now } = valuesOf(perspective);
      return [
        perspective.shop.id,
        {
          bookingId: null,
          personId,
          supersededAt: now,
          ...templateCopy(perspective),
          ...signedAtDesk(perspective),
        },
      ];
    },
  ],
  [signPendingWaiver, (p) => [recordOf(p), signedAtDesk(p)]],
  [sealWaiverRecord, (p) => [recordOf(p), unsealed, valuesOf(p).now]],
  [
    recordWaiverSealVerdict,
    (p) => [recordOf(p), { integrityValid: false, integrityCheckedAt: valuesOf(p).now }],
  ],
  [answerMedicalReferral, (p) => [recordOf(p), { medicalClearancePhysicianName: "Swept" }]],
  [
    recordWaiverDeliveryAttempt,
    (p) => [recordOf(p), { deliveryStatus: "sent", deliveryProviderMessageId: "SMswept" }],
  ],
  [
    recordWaiverProviderStatus,
    (p) => [
      {
        providerMessageId: p.values.providerMessageId,
        shopId: p.shop.id,
        status: "bounced",
        occurredAt: valuesOf(p).now,
        detail: null,
      },
    ],
  ],
  [
    refileWaiverRecord,
    (p) => {
      const { now, personId } = valuesOf(p);
      const moved = { ...unsealed, personId, movedFromPersonId: personId, movedAt: now };
      return [recordOf(p), { moved: { ...moved, movedByPersonId: p.values.actorPersonId }, now }];
    },
  ],
  [
    eraseWaiverGuardianEmail,
    (p) => [
      recordOf(p),
      { actorPersonId: p.values.actorPersonId, now: valuesOf(p).now, written: unsealed },
    ],
  ],
  [
    forgetWaiverMessageIds,
    (p) => [
      {
        shopId: p.shop.id,
        personId: valuesOf(p).personId,
        forgotten: () => sql`'forgotten'`,
        unforgotten: () => undefined,
      },
    ],
  ],
];
