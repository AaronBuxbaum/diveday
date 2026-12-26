import { eq } from "drizzle-orm";
import { vi } from "vitest";
import { mintCapability } from "@/db/accounts/capabilities";
import type { AppDb } from "@/db/client";
import { connectShopWhatsAppAccount } from "@/db/messages/whatsapp-accounts";
import { recordActivityRow } from "@/db/platform/operations";
import {
  bookings,
  notificationDeliveries,
  shops,
  waiverDeliveries,
  waiverDrafts,
  waiverTemplates,
} from "@/db/schema";
import { joinWaiverOwed } from "@/db/waivers/join-waiver-owed";
import { canTextNumber, textableSeats, textWaiverLink } from "@/db/waivers/waiver-delivery";
import {
  currentRecordForToken,
  deskSawGuardian,
  doorNeedsDeskGuardian,
  getWaiverForToken,
  refuseSignedElsewhere,
  releaseKeyLeadTyped,
  type ThreadWaiverKey,
  threadWaiverKey,
} from "@/db/waivers/waiver-doors";
import { clearWaiverDrafts, readWaiverDraft, recordDoorDraft } from "@/db/waivers/waiver-drafts";
import {
  issueWaiverOnJoin,
  openJoinSignStep,
  sendReleasesOnceIdentityKnown,
  settleJoinWaiverDelivery,
} from "@/db/waivers/waiver-join-send";
import {
  markWaiverStarted,
  moveUnsignedWaiverLinks,
  recordDiverMedicalForm,
  recordWaiverProviderStatus,
  releaseDiverMedicalFormFrom,
  retireDeclinedMedicalReview,
  signPendingWaiver,
} from "@/db/waivers/waiver-records";
import { setAsideImportedOverHold } from "@/db/waivers/waiver-refile";
import {
  acknowledgeBrokenWaiverSeal,
  waiverSealStateDigest,
} from "@/db/waivers/waiver-seal-acknowledgements";
import { personContactLeadTyped, seatMinorDeclared } from "@/db/waivers/waiver-signing";
import { getSignedWaiverForDiver } from "@/db/waivers/waivers-audit";
import { completeWaiver, recordWaiverDraft } from "@/db/waivers/waivers-completion";
import {
  getDiverWaiverChannelStates,
  getDiverWaiverRequestStatus,
  recordWaiverDelivery,
} from "@/db/waivers/waivers-delivery-status";
import { activeStaffAttestorId, recordInPersonWaiver } from "@/db/waivers/waivers-in-person";
import { hasLivePersonWaiverRequest } from "@/db/waivers/waivers-requests";
import {
  getCurrentWaiverGeneration,
  getCurrentWaiverTemplate,
  getSignedRecordShopAnswers,
  getWaiverTemplateQuestions,
  shopTimezone,
} from "@/db/waivers/waivers-templates";
import { nowDate } from "@/lib/time/clock";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { connection } from "./messages-inbox";
import { MEDICAL_SCENES } from "./waivers-medical";
import {
  insertPendingRecord,
  insertSigner,
  insertWaiverTrip,
  referralAnswers,
  referralFields,
  signedFields,
} from "./waivers-rows";

const FORM_URL = "https://swept.example.com/form.pdf";

const joinScene = scene(
  async (db, a) => {
    const trip = await insertWaiverTrip(db, a);
    const signer = await insertSigner(db, a, trip.id);
    const minor = await insertSigner(db, a, trip.id);
    await db
      .update(bookings)
      .set({ minorDeclaredAt: a.now, contactTypedByLeadAt: a.now })
      .where(eq(bookings.id, minor.booking.id));
    return { trip, signer, minor };
  },
  ({ shopId, staffId }, { signer, minor }) => [
    call(joinWaiverOwed, shopId, signer.booking.id, nowDate()),
    call(issueWaiverOnJoin, shopId, signer.booking.id),
    call(openJoinSignStep, shopId, signer.booking.id),
    call(sendReleasesOnceIdentityKnown, shopId, [signer.booking.id]),
    call(seatMinorDeclared, {
      shopId,
      personId: minor.person.id,
      bookingId: minor.booking.id,
    }),
    call(personContactLeadTyped, shopId, minor.person.id),
    call(
      releaseKeyLeadTyped,
      { ...doorKey(shopId, minor.booking.id), kind: "release", bookingId: null },
      minor.person.id,
    ),
    call(recordInPersonWaiver, {
      shopId,
      subject: { bookingId: signer.booking.id },
      recordedByPersonId: staffId,
      medicalAttested: true,
    }),
  ],
);

const pendingScene = scene(
  async (db, a) => {
    const trip = await insertWaiverTrip(db, a);
    const signer = await insertSigner(db, a, trip.id);
    const record = await insertPendingRecord(db, a, signer.person.id, {
      bookingId: signer.booking.id,
      deliveryStatus: "sent",
      deliveryProviderMessageId: "swept-message",
    });
    await db.insert(waiverDeliveries).values({
      shopId: a.shopId,
      waiverRecordId: record.id,
      channel: "email",
      status: "sent",
      attemptedAt: a.now,
    });
    await db.insert(waiverDrafts).values({
      shopId: a.shopId,
      waiverRecordId: record.id,
      door: "thread",
      signerName: "Swept Signer",
    });
    const survivor = await insertSigner(db, a, trip.id);
    const key = await threadWaiverKey(db, { shopId: a.shopId, bookingId: signer.booking.id });
    if (!key) throw new Error("no thread waiver key");
    return { trip, signer, record, survivor, key };
  },
  ({ shopId, staffId }, { trip, signer, record, survivor, key }) => {
    const own: ThreadWaiverKey = shopId === key.shopId ? key : { ...key, shopId };
    const door = { shopId, recordId: record.id, door: "thread" as const, linkId: null };
    const recordKey = { shopId, waiverRecordId: record.id };
    return [
      call(readWaiverDraft, door),
      call(recordDoorDraft, door, {
        signerName: "Swept Signer",
        acknowledged: true,
        medicalAnswers: referralAnswers,
        now: nowDate(),
      }),
      call(clearWaiverDrafts, shopId, [record.id]),
      call(getWaiverForToken, own),
      call(currentRecordForToken, own),
      call(recordWaiverDraft, own, {
        signerName: "Swept Signer",
        acknowledged: true,
        medicalAnswers: referralAnswers,
      }),
      call(completeWaiver, own, {
        signerName: "Swept Signer",
        agreed: true,
        medicalAnswers: referralAnswers,
      }),
      call(markWaiverStarted, recordKey, nowDate()),
      call(signPendingWaiver, recordKey, signedFields(nowDate())),
      call(recordWaiverProviderStatus, {
        providerMessageId: "swept-message",
        shopId,
        status: "delivered",
        occurredAt: nowDate(),
        detail: null,
      }),
      call(recordWaiverDelivery, {
        shopId,
        waiverRecordId: record.id,
        channel: "email",
        delivery: { status: "sent", providerMessageId: "swept-resend" },
      }),
      call(settleJoinWaiverDelivery, {
        shopId,
        bookingId: signer.booking.id,
        step: { waiverRecordId: record.id, personId: signer.person.id, tripId: trip.id },
        confirmationSent: true,
      }),
      call(getDiverWaiverChannelStates, shopId, signer.person.id),
      call(getDiverWaiverRequestStatus, shopId, signer.person.id),
      call(moveUnsignedWaiverLinks, {
        shopId,
        bookingIds: [signer.booking.id],
        fromPersonId: signer.person.id,
        toPersonId: survivor.person.id,
        actorPersonId: staffId,
        now: nowDate(),
      }),
    ];
  },
);

const signedScene = scene(
  async (db, a) => {
    const trip = await insertWaiverTrip(db, a);
    const signer = await insertSigner(db, a, trip.id);
    const questions = [
      { id: "swept-question", kind: "text" as const, prompt: "Swept question", required: false },
    ];
    const current = await getCurrentWaiverTemplate(db, a.shopId);
    if (!current) throw new Error("no waiver template");
    const [template] = await db
      .insert(waiverTemplates)
      .values({
        shopId: a.shopId,
        title: "Swept release",
        version: current.version + 1,
        materialGeneration: current.materialGeneration + 6,
        body: "Swept body",
        questions,
      })
      .returning();
    if (!template) throw new Error("no new template");
    const record = await insertPendingRecord(db, a, signer.person.id, {
      bookingId: signer.booking.id,
      ...signedFields(nowDate()),
      signedVia: "desk",
      shopAnswers: [{ ...questions[0], id: "swept-question", answer: "Swept answer" }],
      integrityValid: false,
      integrityCheckedAt: nowDate(),
    });
    const key = await threadWaiverKey(db, { shopId: a.shopId, bookingId: signer.booking.id });
    if (!key) throw new Error("no thread waiver key");
    await db.update(shops).set({ timezone: "Pacific/Auckland" }).where(eq(shops.id, a.shopId));
    return { signer, record, template, key };
  },
  ({ shopId, staffId }, { signer, record, template, key }, a) => {
    const own: ThreadWaiverKey = shopId === key.shopId ? key : { ...key, shopId };
    const read = { shopId, personId: signer.person.id, recordId: record.id };
    return [
      call(getSignedWaiverForDiver, { ...read, readsMedicalAnswers: true }),
      call(getSignedRecordShopAnswers, read),
      call(getWaiverTemplateQuestions, shopId, template.id),
      call(getCurrentWaiverGeneration, shopId),
      call(shopTimezone, shopId),
      call(refuseSignedElsewhere, own),
      call(activeStaffAttestorId, shopId, a.staffId),
      call(acknowledgeBrokenWaiverSeal, {
        shopId,
        recordId: record.id,
        actorPersonId: staffId,
        note: "Swept note",
        expectedStateDigest: waiverSealStateDigest(record),
        now: nowDate(),
      }),
    ];
  },
);

const referredScene = scene(
  async (db, a) => {
    const trip = await insertWaiverTrip(db, a);
    const waiting = await insertSigner(db, a, trip.id);
    const open = await insertPendingRecord(db, a, waiting.person.id, {
      bookingId: waiting.booking.id,
      ...referralFields(nowDate()),
    });
    const sender = await insertSigner(db, a, trip.id);
    const sent = await insertPendingRecord(db, a, sender.person.id, {
      bookingId: sender.booking.id,
      ...referralFields(nowDate()),
      diverMedicalFormUrl: FORM_URL,
      diverMedicalFormSentAt: nowDate(),
    });
    const refused = await insertSigner(db, a, trip.id);
    await insertPendingRecord(db, a, refused.person.id, {
      bookingId: refused.booking.id,
      ...referralFields(nowDate()),
      medicalClearanceDeclinedAt: nowDate(),
      medicalClearanceDeclinedByPersonId: a.staffId,
      medicalClearanceEvaluatedOn: "2026-07-01",
      medicalClearancePhysicianName: "Dr Swept",
    });
    return { waiting, open, sent, refused };
  },
  ({ shopId }, { waiting, open, sent, refused }) => [
    call(
      recordDiverMedicalForm,
      { shopId, waiverRecordId: open.id },
      { url: FORM_URL, sentAt: nowDate() },
      { email: waiting.email, phone: waiting.phone },
    ),
    call(releaseDiverMedicalFormFrom, { shopId, waiverRecordId: sent.id }, FORM_URL),
    call(retireDeclinedMedicalReview, {
      shopId,
      now: nowDate(),
      personId: refused.person.id,
    }),
  ],
);

const importScene = scene(
  async (db, a) => {
    const trip = await insertWaiverTrip(db, a);
    const signer = await insertSigner(db, a, trip.id);
    await insertPendingRecord(db, a, signer.person.id, {
      ...referralFields(new Date(nowDate().getTime() - 60 * 86_400_000)),
    });
    const imported = await insertPendingRecord(db, a, signer.person.id, {
      ...signedFields(nowDate()),
      signatureMethod: "imported",
    });
    return { signer, imported };
  },
  ({ shopId }, { signer, imported }) => [
    call(setAsideImportedOverHold, {
      shopId,
      personId: signer.person.id,
      movedRecordIds: new Set([imported.id]),
      now: nowDate(),
    }),
  ],
);

const seatlessScene = scene(
  async (db, a) => {
    const trip = await insertWaiverTrip(db, a);
    const signer = await insertSigner(db, a, trip.id);
    const record = await insertPendingRecord(db, a, signer.person.id);
    await mintCapability(db, {
      purpose: "release_link",
      shopId: a.shopId,
      subjectId: record.id,
    });
    return signer;
  },
  ({ shopId }, signer) => [call(hasLivePersonWaiverRequest, shopId, signer.person.id)],
);

const doorKey = (shopId: string, recordId: string) => ({
  purpose: "waiver_link" as const,
  shopId,
  recordId,
  token: "swept-token",
  linkId: recordId,
  expiresAt: nowDate(),
});

const counterKey = (shopId: string, bookingId: string, recordId: string) => ({
  ...doorKey(shopId, recordId),
  kind: "counter" as const,
  bookingId,
});

async function minorAtCounter(db: AppDb, a: ShopA) {
  const trip = await insertWaiverTrip(db, a);
  const minor = await insertSigner(db, a, trip.id);
  await db
    .update(bookings)
    .set({ minorDeclaredAt: a.now })
    .where(eq(bookings.id, minor.booking.id));
  const record = await insertPendingRecord(db, a, minor.person.id, {
    bookingId: minor.booking.id,
  });
  return { minor, record };
}

const minorDoorScene = scene(minorAtCounter, ({ shopId }, { minor, record }) => [
  call(doorNeedsDeskGuardian, counterKey(shopId, minor.booking.id, record.id)),
]);

const guardianSeenScene = scene(
  async (db, a) => {
    const { minor, record } = await minorAtCounter(db, a);
    await recordActivityRow(db, {
      shopId: a.shopId,
      code: "waiver_counter_guardian_confirmed",
      actorPersonId: a.staffId,
      subjectPersonId: minor.person.id,
      params: { record: record.id, link: record.id },
    });
    return { minor, record };
  },
  ({ shopId }, { minor, record }) => [
    call(deskSawGuardian, counterKey(shopId, minor.booking.id, record.id), minor.person.id),
  ],
);

const whatsAppScene = scene(
  async (db, a) => {
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, a.shopId));
    await connectShopWhatsAppAccount(db, connection(a.shopId));
  },
  ({ shopId }) => [
    call(canTextNumber, shopId, "+13055550177"),
    call(textWaiverLink, {
      shopId,
      phone: "+13055550177",
      shopName: "Swept",
      locale: "en-US",
      completionUrl: "https://example.com/swept",
    }),
  ],
);

const textScene = scene(
  async (db, a) => {
    vi.stubEnv("SNS_AWS_REGION", "us-east-1");
    vi.stubEnv("SNS_AWS_ACCESS_KEY_ID", "swept-key-id");
    vi.stubEnv("SNS_AWS_SECRET_ACCESS_KEY", "swept-secret");
    vi.stubEnv("SNS_SENDER_ID", "Swept");
    const trip = await insertWaiverTrip(db, a);
    const failed = await insertSigner(db, a, trip.id);
    await db.insert(notificationDeliveries).values({
      shopId: a.shopId,
      bookingId: failed.booking.id,
      kind: "seat_text",
      status: "sent",
      providerStatus: "failed",
      attemptedAt: a.now,
    });
    return failed;
  },
  ({ shopId }, failed) => [
    call(textableSeats, shopId, [{ bookingId: failed.booking.id, phone: failed.phone }]),
  ],
);

export const WAIVERS_SCENES: readonly Scene[] = [
  joinScene,
  pendingScene,
  signedScene,
  referredScene,
  importScene,
  seatlessScene,
  minorDoorScene,
  guardianSeenScene,
  ...MEDICAL_SCENES,
  textScene,
  whatsAppScene,
];
